// Existing rows keep their original seven-day lifetime. Only the new encrypted
// send path opts into retention. Neither a restart nor a client flag can
// retroactively extend a test message or a call invitation.
export async function initializeMessageRetention(pool){
 await pool.query('ALTER TABLE private_test_messages ADD COLUMN IF NOT EXISTS retained boolean NOT NULL DEFAULT false');
 await pool.query('CREATE INDEX IF NOT EXISTS bc_dm_expiring ON private_test_messages(created_at) WHERE NOT retained');
}

const lifetime="interval '7 days'";
const visible=prefix=>`(${prefix}retained OR ${prefix}created_at >= now() - ${lifetime})`;
export const currentMessage=visible('');
export const currentMessageM=visible('m.');
export const messageExpiry=`CASE WHEN NOT retained THEN created_at + ${lifetime} END`;

export function pruneTestMessages(pool){
 // History copies reference the parent message with ON DELETE CASCADE.
 return pool.query(`DELETE FROM private_test_messages WHERE NOT retained AND created_at < now() - ${lifetime}`);
}
