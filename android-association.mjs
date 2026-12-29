// Only the permanent, explicitly approved Android app may be associated with the canonical site.
// A missing or malformed fingerprint must not create a trusted association.
export const androidPackage='com.baaichat.app';
export function androidAssociation(host,env=process.env){
 const h=String(host??'').toLowerCase();
 if(h!=='www.baaichat.com'&&h!=='www.baaichat.com:443')return null;
 if(env.BAAICHAT_ANDROID_ASSOCIATION_ENABLED!=='true')return null;
 const raw=String(env.BAAICHAT_ANDROID_CERT_SHA256??'').trim().toUpperCase();
 if(!/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(raw))return null;
 return [{
  relation:['delegate_permission/common.handle_all_urls'],
  target:{namespace:'android_app',package_name:androidPackage,sha256_cert_fingerprints:[raw]}
 }];
}
