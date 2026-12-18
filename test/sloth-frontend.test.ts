import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const script=readFileSync(new URL('../web/sloth/app.js',import.meta.url),'utf8').replace(/\bboot\(\);\s*$/,'');
const mock={owner:true,guildId:'123456789012345678',permissions:['*']};
const roles=[{id:'223456789012345678',name:'Verifier'},{id:'323456789012345678',name:'Verified'}];
const access={permissionCatalog:{view_dashboard:'View dashboard',review_verification:'Approve verification',ban_members:'Ban members',manage_tasks:'Manage tasks'},access:{'423456789012345678':{permissions:['view_dashboard']}},roleAccess:{[roles[0].id]:true},rolePermissions:{},memberPermissions:{}};
const config={reviewerRoles:[roles[0].id],verifiedRole:roles[1].id,title:'Verification test',description:'Open a private ticket',questions:'Username?'};
function ui(){
 const element={onclick:null};
 const context=vm.createContext({document:{querySelector:()=>element,querySelectorAll:()=>[]},console,fixtures:{mock,roles,access,config},URL,Date});
 vm.runInContext(script,context);
 vm.runInContext(`me=fixtures.mock;guild={guild:{name:"Test"},roles:fixtures.roles,categories:[],channels:[]};api=async path=>path==="/api/access"?fixtures.access:{config:fixtures.config,tickets:[{id:"123",userId:"456",status:"open"},{id:"1234",userId:"789",status:"approved"}]};`,context);
 return (code:string)=>vm.runInContext(code,context);
}
test('permissions have separated editors, preserve every permission and show existing role access',async()=>{
 const run=ui();
 const member=await run('permTab="member";permissionView()');assert.match(member,/Grant member access/);assert.match(member,/Granted members/);assert.doesNotMatch(member,/id="role-choice"/);
 const role=await run('permTab="role";permissionView()');assert.match(role,/Verifier \(access enabled\)/);assert.match(role,/data-perm-search="role-checks"/);assert.match(role,/Approve verification/);assert.match(role,/Ban members/);assert.match(role,/Manage tasks/);assert.doesNotMatch(role,/id="grant-user"/);
 const override=await run('permTab="override";permissionView()');assert.match(override,/Member-specific permissions/);assert.doesNotMatch(override,/id="role-access"/);
});
test('verification separates queue and opener setup while retaining reviewer role IDs',async()=>{
 const run=ui();const queue=await run('verificationView()');assert.match(queue,/data-ticket-status="open"/);assert.match(queue,/data-ticket-status="approved"/);assert.match(queue,/data-verdict="approved"/);assert.doesNotMatch(queue,/id="verify-title"/);
 const setup=await run('verifyTab="setup";verificationView()');assert.match(setup,/id="verify-preview-title"/);assert.match(setup,/Save & publish opener/);assert.match(setup,/value="223456789012345678" checked/);assert.match(setup,/id="reviewer-search"/);assert.doesNotMatch(setup,/data-ticket-status/);
});
