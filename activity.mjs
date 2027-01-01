// Only the authenticated, foreground client can refresh its own session.
// A new account has no activity row. No public profile or lookup API exposes it.
export async function initializeActivity(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS bc_activity (
    account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    show_active boolean NOT NULL,
    show_last_seen boolean NOT NULL,
    seen_at timestamptz,
    CHECK (show_active OR show_last_seen),
    CHECK (show_last_seen OR seen_at IS NULL)
  )`);
  await pool.query('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS active_until timestamptz');
  // Keep the seven-day sharing window even when the chat retains older messages.
  // Call invites, groups and a single unsolicited message never grant access.
  await pool.query(`CREATE OR REPLACE FUNCTION bc_dm_activity(viewer uuid, subject uuid)
    RETURNS jsonb LANGUAGE sql STABLE STRICT AS $$
    SELECT CASE
      WHEN p.show_active AND EXISTS (
        SELECT 1 FROM sessions s WHERE s.account_id=subject
        AND s.active_until>now() AND s.expires_at>now()
      ) THEN jsonb_build_object('active',true)
      WHEN p.show_last_seen AND p.seen_at>now()-interval '7 days'
      THEN jsonb_build_object('lastSeenMinutes',
        5 * floor(extract(epoch FROM now()-p.seen_at)/300)::int)
      ELSE NULL END
    FROM bc_activity p
    WHERE p.account_id=subject AND viewer<>subject
      AND NOT bc_blocked(viewer,subject)
      AND EXISTS (SELECT 1 FROM accounts WHERE id=subject AND suspended_at IS NULL)
      AND EXISTS (SELECT 1 FROM accounts WHERE id=viewer AND suspended_at IS NULL)
      AND EXISTS (SELECT 1 FROM private_test_messages
          WHERE sender=viewer AND recipient=subject AND kind='text' AND hidden_by IS NULL
            AND created_at>=now()-interval '7 days')
      AND EXISTS (SELECT 1 FROM private_test_messages
          WHERE sender=subject AND recipient=viewer AND kind='text' AND hidden_by IS NULL
            AND created_at>=now()-interval '7 days')
    $$`);
}

// Called within the privacy transaction. Turning a switch off also clears its
// timestamp, so a later opt-in cannot republish an earlier visit.
export async function saveActivity(client,id,active,lastSeen) {
  if (!active && !lastSeen) {
    await client.query('DELETE FROM bc_activity WHERE account_id=$1',[id]);
  } else {
    await client.query(`INSERT INTO bc_activity(account_id,show_active,show_last_seen)
      VALUES ($1,$2,$3) ON CONFLICT(account_id) DO UPDATE SET
      show_active=$2,show_last_seen=$3,
      seen_at=CASE WHEN $3 THEN bc_activity.seen_at END`,[id,active,lastSeen]);
  }
  if (!active) await client.query(
    'UPDATE sessions SET active_until=NULL WHERE account_id=$1 AND active_until IS NOT NULL',[id]);
}

export async function touchActivity(pool,id,sessionHash) {
  // Lock settings before updating a lease to serialize with revocation. A tab
  // closing cannot mark a different tab or another device as offline.
  const {rows}=await pool.query(`
    WITH allowed AS MATERIALIZED (
      SELECT p.* FROM bc_activity p
      JOIN sessions s ON s.account_id=p.account_id
      WHERE p.account_id=$1 AND s.token_hash=$2 AND s.expires_at>now()
      FOR UPDATE OF p
    ), live AS (
      UPDATE sessions s SET active_until=now()+interval '65 seconds'
      FROM allowed p WHERE p.show_active AND s.account_id=p.account_id
        AND s.token_hash=$2 AND s.expires_at>now()
        AND (s.active_until IS NULL OR s.active_until<=now()+interval '50 seconds')
    ), seen AS (
      UPDATE bc_activity a SET seen_at=date_trunc('minute',now())
      FROM allowed p WHERE p.account_id=a.account_id AND p.show_last_seen
        AND (p.seen_at IS NULL OR p.seen_at<date_trunc('minute',now()))
    )
    SELECT EXISTS(SELECT 1 FROM allowed) AS enabled`,[id,sessionHash]);
  return rows[0];
}

export async function pruneActivity(pool) {
  await pool.query("UPDATE bc_activity SET seen_at=NULL WHERE seen_at<now()-interval '7 days'");
  await pool.query("UPDATE sessions SET active_until=NULL WHERE active_until<=now()");
}
