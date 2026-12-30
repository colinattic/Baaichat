import {createHmac,timingSafeEqual,randomUUID} from 'node:crypto';
const fail=(message,status=400)=>Object.assign(Error(message),{status});
const kinds=['blue','gold','gray'];
const paid=k=>k==='blue'||k==='gold';
const isAdmin=a=>a.red_verified===true&&a.is_moderator===true;
const key=()=>process.env.STRIPE_TEST_SECRET_KEY?.trim()||'';
const hook=()=>process.env.STRIPE_TEST_WEBHOOK_SECRET?.trim()||'';
const price=k=>process.env[k==='blue'?'STRIPE_TEST_BLUE_PRICE_ID':'STRIPE_TEST_GOLD_PRICE_ID']?.trim()||'';
const ready=k=>paid(k)&&/^(sk|rk)_test_/.test(key())&&/^whsec_/.test(hook())&&/^price_[A-Za-z0-9]+$/.test(price(k));
const base='https://baaichat-2.onrender.com/feed?view=verification';
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const textField=(v,max)=>typeof v==='string'&&v.trim().length<=max?v.trim():null;
function publicUrl(v){if(v==='')return '';try{const u=new URL(v);if(u.protocol!=='https:'||u.username||u.password||v.length>300)throw Error();return u.href;}catch{throw fail('Enter a public HTTPS reference link.');}}
// Never waive an ongoing subscription or an unresolved checkout.
const canWaive=`((v.stripe_session_id IS NULL AND v.stripe_subscription_id IS NULL)
 OR COALESCE(v.billing_status IN ('canceled','incomplete_expired'),false))`;
export async function initializeVerification(pool){
 await pool.query(`CREATE TABLE IF NOT EXISTS verification_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),account_id UUID NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('blue','gold','gray')),label TEXT NOT NULL CHECK(char_length(label) BETWEEN 2 AND 100),
  reference_url TEXT NOT NULL DEFAULT '' CHECK(char_length(reference_url)<=300),status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','declined','revoked')),
  review_reason TEXT NOT NULL DEFAULT '',reviewed_by UUID REFERENCES accounts(id),created_at TIMESTAMPTZ NOT NULL DEFAULT now(),reviewed_at TIMESTAMPTZ,
  stripe_session_id TEXT UNIQUE,stripe_subscription_id TEXT UNIQUE,stripe_customer_id TEXT,stripe_attempt UUID NOT NULL DEFAULT gen_random_uuid(),
  billing_status TEXT,paid_until TIMESTAMPTZ)`);
 await pool.query(`ALTER TABLE verification_applications ADD COLUMN IF NOT EXISTS payment_waived BOOLEAN NOT NULL DEFAULT false
  CHECK (NOT payment_waived OR (kind='blue' AND status='approved'))`);
 await pool.query('CREATE INDEX IF NOT EXISTS verification_pending ON verification_applications(created_at DESC) WHERE status=\'pending\'');
 await pool.query(`CREATE TABLE IF NOT EXISTS verification_audit(id BIGSERIAL PRIMARY KEY,application_id UUID NOT NULL,moderator UUID NOT NULL REFERENCES accounts(id),action TEXT NOT NULL,reason TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
 await pool.query(`CREATE OR REPLACE FUNCTION bc_badge(account_uuid uuid) RETURNS text LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN a.red_verified THEN 'red' WHEN v.status='approved' AND v.kind='gray' THEN 'gray'
 WHEN v.status='approved' AND v.kind='blue' AND v.payment_waived THEN 'blue'
 WHEN v.status='approved' AND v.kind IN ('blue','gold') AND v.billing_status='active' AND v.paid_until>now() THEN v.kind ELSE NULL END
 FROM accounts a LEFT JOIN verification_applications v ON v.account_id=a.id WHERE a.id=account_uuid AND a.suspended_at IS NULL $$`);
}
async function stripe(path,fields,idempotency,fetcher=fetch){
 if(!/^(sk|rk)_test_/.test(key()))throw fail('Stripe test mode is not configured.',503);
 const headers={Authorization:'Bearer '+key(),'Stripe-Version':'2024-06-20'};
 if(fields){headers['Content-Type']='application/x-www-form-urlencoded';if(idempotency)headers['Idempotency-Key']=idempotency;}
 const response=await fetcher('https://api.stripe.com/v1/'+path,{method:fields?'POST':'GET',headers,body:fields?new URLSearchParams(fields):undefined,redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!response.ok)throw fail('Stripe test service unavailable. Check your test configuration.',503);
 const data=await response.json();if(data.livemode===true)throw fail('Live Stripe objects are not accepted.',403);return data;
}
function checkedUrl(v,host){try{const u=new URL(v);if(u.protocol!=='https:'||u.hostname!==host||u.username||u.password)throw Error();return u.href;}catch{throw fail('Unexpected Stripe URL.',503);}}
async function transaction(pool,fn){const c=await pool.connect();try{await c.query('BEGIN');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){try{await c.query('ROLLBACK');}catch{}throw e;}finally{c.release();}}
async function lockApplication(c,id){const r=await c.query('SELECT * FROM verification_applications WHERE account_id=$1 FOR UPDATE',[id]);return r.rows[0];}
function safeApplication(a){if(!a)return null;return {id:a.id,revision:a.stripe_attempt,kind:a.kind,label:a.label,reference_url:a.reference_url,status:a.status,payment_waived:a.payment_waived,review_reason:a.review_reason,created_at:a.created_at,reviewed_at:a.reviewed_at,billing_status:a.billing_status,paid_until:a.paid_until,has_checkout:!!a.stripe_session_id,has_customer:!!a.stripe_customer_id};}
function subscriptionId(v){const id=typeof v==='string'?v:v?.id;return typeof id==='string'&&/^sub_[A-Za-z0-9]+$/.test(id)?id:null;}
async function syncSubscription(c,a,subId){
 if(!subId)return a;
 const sub=await stripe('subscriptions/'+encodeURIComponent(subId));
 if(sub.livemode!==false||sub.id!==subId||sub.metadata?.bc_application!==a.id||sub.metadata?.bc_kind!==a.kind||!sub.items?.data?.some(x=>x.price?.id===price(a.kind)))throw fail('Subscription does not match this application.',409);
 const customer=typeof sub.customer==='string'?sub.customer:sub.customer?.id;
 if(!/^cus_[A-Za-z0-9]+$/.test(customer||'')||(a.stripe_customer_id&&a.stripe_customer_id!==customer))throw fail('Subscription customer mismatch.',409);
 const end=Number(sub.current_period_end||sub.items?.data?.find(x=>x.price?.id===price(a.kind))?.current_period_end||0);
 const until=Number.isFinite(end)&&end>0&&end<4102444800?new Date(end*1000):null;
 const r=await c.query('UPDATE verification_applications SET stripe_subscription_id=$2,stripe_customer_id=$3,billing_status=$4,paid_until=$5 WHERE id=$1 RETURNING *',[a.id,sub.id,customer,sub.status,until]);return r.rows[0];
}
async function syncCheckout(c,a){
 if(!a.stripe_session_id)return {a,session:null};
 const session=await stripe('checkout/sessions/'+encodeURIComponent(a.stripe_session_id));
 if(session.livemode!==false||session.id!==a.stripe_session_id||session.client_reference_id!==a.id||session.metadata?.bc_application!==a.id)throw fail('Checkout does not match this application.',409);
 if(session.status==='complete'&&(session.payment_status==='paid'||a.stripe_subscription_id)&&subscriptionId(session.subscription))a=await syncSubscription(c,a,subscriptionId(session.subscription));
 else if(a.stripe_subscription_id)a=await syncSubscription(c,a,a.stripe_subscription_id);
 return {a,session};
}
export function verifyStripeSignature(raw,signature,secret,now=Date.now()){
 if(!Buffer.isBuffer(raw)||typeof signature!=='string'||!secret)return false;
 const parts=signature.split(',').map(p=>p.split('='));const ts=parts.find(([k])=>k==='t')?.[1];
 if(!/^\d{1,12}$/.test(ts||'')||Math.abs(now/1000-Number(ts))>300)return false;
 const expected=createHmac('sha256',secret).update(ts+'.').update(raw).digest();
 return parts.filter(([k,v])=>k==='v1'&&/^[0-9a-f]{64}$/.test(v||'')).some(([,v])=>timingSafeEqual(expected,Buffer.from(v,'hex')));
}
export async function handleStripeWebhook(pool,raw,signature){
 if(!/^whsec_/.test(hook())||!verifyStripeSignature(raw,signature,hook()))throw fail('Invalid webhook signature.',400);
 let e;try{e=JSON.parse(raw.toString());}catch{throw fail('Invalid webhook.');}
 if(e.livemode!==false)return {received:true};
 const obj=e.data?.object;if(!obj)return {received:true};
 const checkout=['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed'].includes(e.type);
 const subscription=['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted'].includes(e.type);
 if(!checkout&&!subscription)return {received:true};
 const applicationId=obj.metadata?.bc_application;if(!uuid(applicationId))return {received:true};
 return transaction(pool,async c=>{
 const r=await c.query('SELECT * FROM verification_applications WHERE id=$1 FOR UPDATE',[applicationId]);let a=r.rows[0];
 if(!a||a.payment_waived||!paid(a.kind)||!ready(a.kind))return {received:true};
 // Never trust the event's status/price or a browser redirect. Re-read the exact saved Stripe session.
 if(!a.stripe_session_id||(checkout&&obj.id!==a.stripe_session_id))return {received:true};
 const synced=await syncCheckout(c,a);a=synced.a;
 if(subscription&&a.stripe_subscription_id!==obj.id)return {received:true};
 return {received:true};
 });
}
export async function verificationAction(pool,actor,b){
 if(b.action==='get'){
  const r=await pool.query('SELECT * FROM verification_applications WHERE account_id=$1',[actor.id]);
  const badge=await pool.query('SELECT bc_badge($1) AS badge',[actor.id]);
  return {application:safeApplication(r.rows[0]),badge:badge.rows[0]?.badge||null,test_mode:true,blue_ready:ready('blue'),gold_ready:ready('gold')};
 }
 if(b.action==='admin_list'){
  if(!isAdmin(actor))throw fail('Moderator access required.',403);
  const r=await pool.query(`SELECT v.id,v.stripe_attempt AS revision,v.kind,v.label,v.reference_url,v.status,v.review_reason,v.created_at,v.billing_status,v.payment_waived,${canWaive} AS can_waive,bc_badge(a.id) AS badge,a.username FROM verification_applications v JOIN accounts a ON a.id=v.account_id WHERE NOT a.red_verified ORDER BY (v.status='pending') DESC,v.created_at DESC LIMIT 100`);
  const audit=await pool.query('SELECT x.action,x.reason,x.created_at,a.username AS target_username FROM verification_audit x JOIN verification_applications v ON v.id=x.application_id JOIN accounts a ON a.id=v.account_id ORDER BY x.id DESC LIMIT 30');return {applications:r.rows,audit:audit.rows};
 }
 if(b.action==='admin_review'){
  if(!isAdmin(actor))throw fail('Moderator access required.',403);
  const reason=textField(b.reason,200);
  const blueApproval=['approved_without_payment','approved_with_payment'].includes(b.decision);
  const decision=blueApproval?'approved':b.decision;
  const waive=b.decision==='approved_without_payment';
  if(!uuid(b.id)||!uuid(b.revision)||!['approved','declined','revoked'].includes(decision)||!reason||reason.length<3)
   throw fail('Choose a decision and reason (3–200 characters).');
  // Grant, notify and audit together. A stale review cannot change a later application.
  const r=await pool.query(`WITH changed AS (
    UPDATE verification_applications v SET status=$2,review_reason=$3,reviewed_by=$4,reviewed_at=now(),payment_waived=$6
    FROM accounts a WHERE v.id=$1 AND v.stripe_attempt=$5 AND a.id=v.account_id
      AND NOT a.red_verified AND NOT a.is_moderator AND a.id<>$4
      AND ((v.status='pending' AND $2 IN ('approved','declined')) OR (v.status='approved' AND $2='revoked'))
      AND ($2<>'approved' OR (v.kind='blue')=$7::boolean)
      AND (NOT $6::boolean OR ${canWaive})
    RETURNING v.id,v.account_id),
   notified AS (INSERT INTO realtime_alerts(recipient,event) SELECT account_id,$2 FROM changed)
   INSERT INTO verification_audit(application_id,moderator,action,reason)
   SELECT id,$4,$8,$3 FROM changed RETURNING id`,[b.id,decision,reason,actor.id,b.revision,waive,blueApproval,b.decision]);
  if(!r.rowCount)throw fail('Application changed. Refresh the review list and check the latest details.',409);return {ok:true};
 }
 if(actor.red_verified||actor.is_moderator)throw fail('Red verification is reserved and cannot be purchased.',403);
 if(b.action==='apply'){
  const label=textField(b.label,100),ref=textField(b.reference,300);
  if(!kinds.includes(b.kind)||!label||label.length<2||ref===null)throw fail('Enter the requested application details.');
  const url=publicUrl(ref);if(b.kind!=='blue'&&!url)throw fail('A public official website is required.');
  return transaction(pool,async c=>{
   const a=await lockApplication(c,actor.id);
   if(!a){
    const inserted=await c.query('INSERT INTO verification_applications(account_id,kind,label,reference_url) VALUES($1,$2,$3,$4) ON CONFLICT(account_id) DO NOTHING RETURNING id',[actor.id,b.kind,label,url]);
    if(!inserted.rowCount)throw fail('Application already submitted. Refresh to see its status.',409);
    return {ok:true};
   }
   const change=a.kind!==b.kind;
   const switchPaid=change&&paid(a.kind)&&paid(b.kind);
   if(change&&(b.switchFrom!==a.kind||b.revision!==a.stripe_attempt||b.previousStatus!==a.status))
    throw fail('Your application changed. Refresh the page and select your new badge again.',409);
   if(!switchPaid&&a.status==='pending')throw fail('Your application is already under review.',409);
   if(!switchPaid&&!['declined','revoked'].includes(a.status))throw fail('Already approved. Refresh to view your badge or billing options.',409);
   if(change&&(a.stripe_session_id||a.stripe_subscription_id)){
    const state=await syncCheckout(c,a);
    const session=state.session;
    if(session?.status==='open'&&session.payment_status==='unpaid'&&!session.subscription&&!a.stripe_subscription_id){
     let closed;
     try{
      closed=await stripe('checkout/sessions/'+encodeURIComponent(session.id)+'/expire',{},'bc-expire-'+session.id);
     }catch{throw fail('Could not close the previous checkout. Refresh billing status and try again.',409);}
     if(closed.id!==session.id||closed.status!=='expired'||closed.livemode!==false||closed.payment_status!=='unpaid')
      throw fail('Checkout changed. Refresh billing status before switching.',409);
    }else if(!(session?.status==='expired'&&!state.a.stripe_subscription_id&&!session.subscription&&session.payment_status==='unpaid')&&
      !(session?.status==='complete'&&['canceled','incomplete_expired'].includes(state.a.billing_status))){
     throw fail('Payment is processing or a subscription is active. Refresh billing status or manage your subscription.',409);
    }
   }
   await c.query(`UPDATE verification_applications SET kind=$2,label=$3,reference_url=$4,status='pending',payment_waived=false,
    review_reason='',reviewed_by=NULL,reviewed_at=NULL,created_at=now(),stripe_attempt=gen_random_uuid(),
    stripe_session_id=CASE WHEN $5 THEN NULL ELSE stripe_session_id END,
    stripe_subscription_id=CASE WHEN $5 THEN NULL ELSE stripe_subscription_id END,
    stripe_customer_id=CASE WHEN $5 THEN NULL ELSE stripe_customer_id END,
    billing_status=CASE WHEN $5 THEN NULL ELSE billing_status END,
    paid_until=CASE WHEN $5 THEN NULL ELSE paid_until END WHERE id=$1`,[a.id,b.kind,label,url,change]);
   return {ok:true};
  });
 }
 if(!['checkout','refresh','portal'].includes(b.action))throw fail('Invalid verification action.');
 return transaction(pool,async c=>{
 let a=await lockApplication(c,actor.id);
 if(a?.payment_waived)throw fail('This Blue badge is approved without payment.',409);
 if(!a||!paid(a.kind)||!ready(a.kind))throw fail('Stripe test configuration is not available yet.',503);
 if(b.action==='refresh'){if(a.stripe_session_id)({a}=await syncCheckout(c,a));return {application:safeApplication(a)};}
 if(b.action==='portal'){
 if(!a.stripe_customer_id)throw fail('No Stripe test subscription yet.',409);
 const p=await stripe('billing_portal/sessions',{customer:a.stripe_customer_id,return_url:base});return {url:checkedUrl(p.url,'billing.stripe.com')};
 }
 if(a.status!=='approved')throw fail('Review approval is required before checkout.',403);
 if(a.stripe_session_id){
  const sync=await syncCheckout(c,a);a=sync.a;
  if(sync.session?.status==='open'&&sync.session.url)return {url:checkedUrl(sync.session.url,'checkout.stripe.com')};
  if(sync.session?.status==='complete'&&!['canceled','incomplete_expired'].includes(a.billing_status))throw fail('A subscription already exists. Use Manage subscription.',409);
  if(sync.session?.status!=='expired'&&!(sync.session?.status==='complete'&&['canceled','incomplete_expired'].includes(a.billing_status)))throw fail('Existing checkout is not ready to be replaced.',409);
  const r=await c.query('UPDATE verification_applications SET stripe_session_id=NULL,stripe_subscription_id=NULL,billing_status=NULL,paid_until=NULL,stripe_attempt=$2 WHERE id=$1 RETURNING *',[a.id,randomUUID()]);a=r.rows[0];
 }
 const configured=await stripe('prices/'+encodeURIComponent(price(a.kind)));
 if(configured.livemode!==false||configured.active!==true||configured.type!=='recurring'||configured.recurring?.interval!=='month'||configured.recurring?.interval_count!==1||!Number.isInteger(configured.unit_amount)||configured.unit_amount<=0)throw fail('Configure an active monthly test price.',503);
 const fields={mode:'subscription','payment_method_types[0]':'card','line_items[0][price]':configured.id,'line_items[0][quantity]':'1',client_reference_id:a.id,'metadata[bc_application]':a.id,'metadata[bc_kind]':a.kind,'subscription_data[metadata][bc_application]':a.id,'subscription_data[metadata][bc_kind]':a.kind,success_url:base+'&billing=returned',cancel_url:base};
 if(a.stripe_customer_id)fields.customer=a.stripe_customer_id;
 const session=await stripe('checkout/sessions',fields,'bc-test-'+a.stripe_attempt);
 const url=checkedUrl(session.url,'checkout.stripe.com');if(session.livemode!==false||!/^cs_test_[A-Za-z0-9]+$/.test(session.id||''))throw fail('Invalid test checkout session.',503);
 await c.query('UPDATE verification_applications SET stripe_session_id=$2 WHERE id=$1',[a.id,session.id]);return {url};
 });
}
