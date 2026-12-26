// Two made-up PGs with the same room numbers and mobiles, checked against the real server code.
// Every route is tried by the wrong owner, and PG ALPHA must come out unchanged.
// `call` sends one request as a person, `db` is a client that can read every table.
const STORED=['pgs','pg_members','settings','rooms','tenants','payments','payment_claims','room_history','expenses','complaints','invitations','invoices','invoice_counters'];
const assert=(c,m)=>{if(!c)throw new Error('Failed: '+(m||'check'))};

/** Takes out the two made-up PGs and their files. */
export async function cleanUp(db){
  const {data}=await db.from('pg_members').select('pg_id').in('email',['owner.a@example.com','owner.b@example.com']);
  for(const {pg_id} of data||[]){
    for(const [bucket,deep] of [['tenant-files',false],['payment-screenshots',true]]){
      const at=async dir=>((await db.storage.from(bucket).list(dir)).data||[]).map(f=>dir+'/'+f.name);
      let files=await at(String(pg_id)); if(deep)files=(await Promise.all(files.map(at))).flat();
      if(files.length)await db.storage.from(bucket).remove(files);
    }
    for(const [t,k] of [['invoices','pg_id'],['pgs','id']]){const {error}=await db.from(t).delete().eq(k,pg_id);if(error)throw new Error(error.message)}
  }
}

export async function checkTwoPgs(call,db,{live=false,checkLinks=async()=>{}}={}){
const rows=async(t,f)=>{const {data,error}=await f(db.from(t).select('*'));if(error)throw new Error(error.message);return data};
const kept=async pg=>((await db.storage.from('tenant-files').list(String(pg))).data||[]).map(f=>f.name).sort();
let n=0;const ok=(c,m)=>{n++;assert(c,m)};
const want=async(s,m,p,b,e)=>{const r=await call(m,p,b,e);n++;assert(r.s===s,`${m} ${p} as ${e}: ${r.s} ${JSON.stringify(r.b).slice(0,300)}`);return r.b};
const today=new Date(Date.now()+330*6e4).toISOString().slice(0,10),month=today.slice(0,7);
const types=[{name:'Single',beds:1,bedRent:7000},{name:'Double',beds:2,bedRent:5000,wholeRent:9000},{name:'Six bed',beds:6,bedRent:3000}];
const A='owner.a@example.com',B='owner.b@example.com';
const mk=(nme)=>({pgName:nme,address:'MARK'+nme,managerName:'M '+nme,managerPhone:'9000000001',room_types:types,geyser_charge:300,default_deposit:3000,rent_due_rule:'joining'});
await want(400,'POST','/signup',{...mk('x'),room_types:[]},A);
await want(201,'POST','/signup',mk('ALPHA'),A); await want(409,'POST','/signup',mk('ALPHA'),A); await want(201,'POST','/signup',mk('BETA'),B);
const seed=async(o,tag,ph)=>{const x={};
 x.rooms=(await want(201,'POST','/admin/rooms/bulk',{rooms:[{number:'101',type:'Double',floor:'Ground'},{number:'A-2, "Terrace"',type:'Six bed'},{number:'Terrace',type:'single'}]},o)).rooms;
 await want(409,'POST','/admin/rooms/bulk',{rooms:[{number:'999',type:'Single'},{number:'TERRACE',type:'Single'}]},o);
 x.t1=(await want(201,'POST','/admin/tenants',{name:tag+' ONE',email:tag.toLowerCase()+'1@example.com',phone:'98'+ph+'01',roomNumber:'101',occupancy:'bed',uses_geyser:true,joinDate:'2025-01-10',depositMethod:'UPI'},o)).tenant;
 x.t2=(await want(201,'POST','/admin/tenants',{name:tag+' TWO',phone:'98'+ph+'02',roomNumber:'A-2, "Terrace"',occupancy:'bed',joinDate:today,depositAmount:0},o)).tenant;
 x.pay=(await want(201,'POST','/admin/payments',{tenantId:x.t1.id,amount:1000,date:today,billing_month:month},o)).payment;
 x.exp=(await want(201,'POST','/admin/expenses',{title:tag+' water',amount:50},o)).expense;
 const e1=tag.toLowerCase()+'1@example.com';
 x.claim=(await want(201,'POST','/my/payments',{amount:500,screenshot:'data:image/png;base64,aGk='},e1)).claim;
 x.comp=(await want(201,'POST','/my/complaints',{title:tag+' tap',description:'d'},e1)).complaint;
 x.link=(await want(200,'POST',`/admin/tenants/${x.t2.id}/application-link`,{},o)).token;
 x.inv=(await want(201,'POST','/admin/invoices',{kind:'rent',month},o));
 x.dep=(await want(201,'POST','/admin/invoices',{kind:'deposit_receipt',tenantIds:[x.t1.id]},o)).created[0];
 x.invite=(await want(201,'POST','/admin/invitations',{tenantId:x.t2.id,tenantEmail:tag.toLowerCase()+'2@example.com',tenantName:tag},o)).invitation;
 x.code=(await want(200,'GET','/me',null,o)).pg.publicCode; return x};
// Same mobiles and same room numbers in both PGs.
const a=await seed(A,'ALPHA','111111'),b=await seed(B,'BETA','111111');
const idOf=async e=>(await rows('pg_members',q=>q.eq('email',e)))[0].pg_id;
const pa=await idOf(A),pb=await idOf(B); ok(pa!==pb);
ok(a.t1.rentAmount===5300&&a.t1.deposit_amount===3000&&a.t2.deposit_amount===0);
ok(a.inv.created.length===2&&a.inv.created[0].number.startsWith('R/')&&b.inv.created[0].number===a.inv.created[0].number);
ok(a.inv.created.find(i=>i.tenant_id===a.t1.id).lines.length===2);
ok((await want(201,'POST','/admin/invoices',{kind:'rent',month},A)).created.length===0);
const h=await rows('room_history',q=>q.eq('tenant_id',a.t1.id)); ok(h.length===1&&h[0].billing_month===month,'no old charges');
const TABLES=['rooms','tenants','applications','payments','expenses','complaints','settings','payment_claims','room_history','invoices'];
const snap=async()=>{const o={};for(const t of STORED)o[t]=(await rows(t,q=>q.eq(t==='pgs'?'id':'pg_id',pa))).map(x=>JSON.stringify(x)).sort();
  return JSON.stringify([o,await kept(pa)])};
const before=await snap();
const clean=(r,w)=>{n++;const s=JSON.stringify(r);assert(!/ALPHA|alpha/.test(s),'leak in '+w+': '+s.slice(0,300))};
for(const t of TABLES)for(const l of ['','&lite=1'])clean(await want(200,'GET',`/admin/table?name=${t}${l}`,null,B),t);
clean(await want(200,'GET','/admin/tables?names='+TABLES.join(','),null,B),'tables');
for(const r of ['101','A-2, "Terrace"','x,pg_id.eq.'+pa,'x"),or(id.gt.0'])clean(await want(200,'GET',`/admin/rooms/${encodeURIComponent(r)}/history`,null,B),'history '+r);
clean(await want(200,'GET','/admin/tenant-photos',null,B),'photos');
clean(await want(200,'GET',`/admin/tenants/${a.t1.id}`,null,B),'tenant');
const i=a.t1.id;
const tries=[['GET',`/admin/tenants/${i}/files`],['PATCH',`/admin/tenants/${i}`,{name:'HACK'}],['DELETE',`/admin/tenants/${a.t2.id}`],['POST',`/admin/tenants/${i}/application-link`,{}],
['POST',`/admin/tenants/${i}/move-room`,{toRoomNumber:'Terrace'}],['POST','/admin/tenants/swap',{tenantId:i,otherTenantId:b.t2.id}],['POST',`/admin/tenants/${i}/move-out`,{}],
['POST',`/admin/tenants/${i}/waive-rent`,{month,expected:5300,reason:'x'}],['POST',`/admin/tenants/${i}/deposit-refund`,{method:'Cash'}],
['POST',`/admin/applications/${i}/approve`,{roomNumber:'Terrace',occupancy:'bed',depositMethod:'Cash'}],
['POST','/admin/payments',{tenantId:i,amount:5}],['PATCH',`/admin/payments/${a.pay.id}`,{amount:1}],['DELETE',`/admin/payments/${a.pay.id}`],
['GET',`/admin/payment-claims/${a.claim.id}/screenshot`],['POST',`/admin/payment-claims/${a.claim.id}/approve`,{}],['POST',`/admin/payment-claims/${a.claim.id}/reject`,{}],
['PATCH',`/admin/rooms/${a.rooms[2].id}`,{status:'Maintenance'}],['DELETE',`/admin/rooms/${a.rooms[2].id}`],['DELETE',`/admin/expenses/${a.exp.id}`],
['PATCH',`/admin/complaints/${a.comp.id}`,{status:'Resolved'}],['DELETE',`/admin/complaints/${a.comp.id}`],['POST',`/admin/invoices/${a.dep.id}/cancel`,{reason:'x'}],
['POST','/admin/invitations',{tenantId:i,tenantEmail:'z@example.com',tenantName:'z'}]];
for(const [m,p,bd] of tries){const r=await call(m,p,bd,B);n++;assert(r.s>=400,`${m} ${p} gave ${r.s}`);clean(r.b,p)}
await call('POST',`/admin/applications/${i}/reject`,{},B);
const iv=await want(201,'POST','/admin/invoices',{kind:'rent',month,tenantIds:[i]},B);ok(!iv.created.length&&!iv.skipped.length);
await want(200,'PUT','/admin/settings',{pgName:'BETA2'},B); await want(200,'POST','/admin/rent/recalculate',{},B);
// residents: only their own record; no owner routes
const me=await want(200,'GET','/my/dashboard',null,'beta1@example.com');clean(me,'dash');ok(me.tenant.id===b.t1.id&&me.invoices.length===2);
for(const p of ['/admin/table?name=tenants','/admin/tenants/1'])await want(403,'GET',p,null,'alpha1@example.com');
await want(403,'GET','/admin/table?name=tenants',null,'nobody@example.com'); await want(409,'POST','/signup',mk('Z'),'alpha1@example.com');
// public form: needs the PG's code and stays in that PG
await want(400,'GET','/application-form?room=101&phone=9811111101');
ok((await want(200,'GET',`/application-form?room=101&phone=9811111101&pg=${b.code}`)).tenant.name==='BETA ONE');
ok((await want(200,'GET',`/pg-name?pg=${b.code}`)).pgName==='BETA2'); await want(404,'GET','/pg-name?pg=aaaaaaaaaa');
ok((await want(200,'GET',`/application-form?token=${b.link}`)).tenant.name==='BETA TWO');
const form={pg:b.code,name:'new person',fatherName:'f',homeAddress:'h',phone:'9822222222',email:'new@example.com',emergencyName:'e',emergencyPhone:'9833333333',photo:'data:image/png;base64,aa',idType1:'x',idFile1:'data:image/png;base64,aa',roomNumber:'terrace'};
await want(400,'POST','/application-form',{...form,photo:'data:image/svg+xml;base64,aa'}); ok((await kept(pb)).length===0,'bad type kept nothing');
const app=(await want(201,'POST','/application-form',form)).tenant;
ok((await kept(pb)).length===2&&(await kept(pa)).length===0,'files in own folder');
const row=(await rows('tenants',q=>q.eq('id',app.id)))[0];ok(row.photo.startsWith(`file:${pb}/`)&&row.photo.length<80,'path only');
const fl=(await want(200,'GET',`/admin/tenants/${app.id}/files`,null,B)).data;ok(fl.photo.startsWith('https://')&&fl.id_file_1.includes('.png'),'links');
if(live)await checkLinks(fl.photo);
ok((await want(200,'GET','/admin/tenant-photos',null,B)).data[app.id].startsWith('https://'));
ok(!JSON.stringify(await want(200,'GET','/admin/table?name=applications',null,B)).includes('file:'),'no paths leave');
await want(404,'GET',`/admin/tenants/${app.id}/files`,null,A); ok(!(app.id in (await want(200,'GET','/admin/tenant-photos',null,A)).data));
// a new upload replaces the old file; a form with no new files keeps them
const lk=(await want(200,'POST',`/admin/tenants/${app.id}/application-link`,{},B)).token;
const got=(await want(200,'GET',`/application-form?token=${lk}`)).tenant;ok(got.photo.startsWith('https://'));
await want(200,'POST','/application-form',{...form,token:lk,photo:got.photo,idFile1:'data:application/pdf;base64,aGk='});
const now=await kept(pb);ok(now.length===2&&now.some(k=>k.endsWith('.pdf')),'replaced');
ok((await want(200,'GET',`/admin/tenants/${app.id}/files`,null,B)).data.id_file_1.includes('.pdf?'));
await want(404,'POST',`/admin/applications/${app.id}/approve`,{roomNumber:'nope',occupancy:'bed',depositMethod:'Cash'},B);
await want(200,'POST',`/admin/applications/${app.id}/approve`,{roomNumber:'Terrace',occupancy:'bed',depositMethod:'Cash',depositAmount:2500},B);
await want(403,'POST','/accept-invite',{token:a.invite.token},B); await want(404,'POST','/accept-invite',{token:a.invite.token},'beta1@example.com');
await want(403,'POST','/accept-invite',{token:a.invite.token},'nobody@example.com');
ok(await snap()===before,'PG ALPHA changed');
const tmp=(await want(201,'POST','/application-form',{...form,phone:'9844444444',email:'tmp@example.com',roomNumber:'101'})).tenant;ok((await kept(pb)).length===4);await want(200,'DELETE',`/admin/tenants/${tmp.id}`,null,B);ok((await kept(pb)).length===2,'removed with the tenant');
// inside one PG
await want(409,'PUT','/admin/settings',{room_types:types.slice(1)},A); await want(400,'PUT','/admin/settings',{gstin:'BAD'},A);
await want(409,'DELETE',`/admin/tenants/${a.t2.id}`,null,A);
await want(409,'POST',`/admin/tenants/${i}/deposit-refund`,{method:'Cash'},A);
await want(200,'POST',`/admin/tenants/${i}/move-out`,{},A);
await want(400,'POST',`/admin/tenants/${i}/deposit-refund`,{method:'Cash',deduction:500},A);
ok((await want(200,'POST',`/admin/tenants/${i}/deposit-refund`,{method:'UPI',deduction:500,reason:'Broken lamp'},A)).tenant.deposit_deduction===500);
const rf=(await want(201,'POST','/admin/invoices',{kind:'deposit_refund',tenantIds:[i]},A)).created[0];ok(rf.total===2500&&rf.number.startsWith('F/'));
const r1=a.inv.created[0];await want(200,'POST',`/admin/invoices/${r1.id}/cancel`,{reason:'typo'},A);
const again=(await want(201,'POST','/admin/invoices',{kind:'rent',month},A)).created;ok(again.length===1&&again[0].number.endsWith('0003'));
ok((await db.from('invoices').update({total:1}).eq('id',again[0].id)).error,'an issued invoice stays as it is');
ok((await db.from('payments').insert({pg_id:pb,tenantId:i,amount:1,date:'x'})).error,'no payment across PGs');
ok((await call('POST','/admin/ai',{query:'hi'},A)).b.configured===false);
return n;
}
