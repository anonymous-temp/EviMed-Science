import assert from 'node:assert/strict';
import test from 'node:test';
import {migrateNotifications} from '../src/notificationPersistence.mjs';
import {consistencyConstraintsOf} from '../src/consistencyConstraints.mjs';

// A database double. `opened` counts transactions as they begin; `migrated` counts those that ran a module's migration (its advisory lock).
// A committed standalone GEO migration then validates its row invariants (consistencyConstraints.mjs), each in a transaction of its own:
// those are opened and are not migrations, so the cache properties below are read from `migrated`, and `opened` says what else ran.
const fakeDatabase=({blockStandalone=false}={})=>{
 const state={scoped:true,opened:0,migrated:0,release:()=>{}};
 const barrier=new Promise(resolve=>{state.release=resolve;});
 state.database={transactionScope:()=>state.scoped?{}:null,transaction:async operation=>{
  state.opened++;
  if(blockStandalone&&!state.scoped)await barrier;
  return operation({query:async sql=>{if(/pg_advisory_xact_lock\(hashtext\('evimed-(inbox|geo)-v1'\)\)/.test(sql))state.migrated++;return {rows:[]};}});
 }};
 return state;
};

test('a migration in an enclosing transaction cannot populate the committed migration cache',async()=>{
 const state=fakeDatabase();
 await migrateNotifications(state.database);
 // The owning transaction may roll back its DDL after the savepoint succeeds.
 await migrateNotifications(state.database);
 assert.equal(state.migrated,2);
 state.scoped=false;
 await migrateNotifications(state.database);
 await migrateNotifications(state.database);
 assert.equal(state.migrated,3,'a standalone committed migration still caches normally');
 assert.equal(state.opened,3,'the inbox migration opens nothing beside itself');
});

test('GEO savepoint migrations cannot satisfy later transactions until committed standalone',async()=>{
 const {migrateGeo,GEO_SCHEMA}=await import('../src/geoPersistence.mjs');
 const invariants=consistencyConstraintsOf(GEO_SCHEMA).length;
 assert.ok(invariants>0,'the GEO tables carry row invariants, so the validation transactions below are really there');
 const state=fakeDatabase();
 await migrateGeo(state.database);
 await migrateGeo(state.database);
 assert.equal(state.migrated,2);
 assert.equal(state.opened,2,'a migration inside a scope validates nothing: its DDL may still roll back with the owner');
 state.scoped=false;
 await migrateGeo(state.database);
 await migrateGeo(state.database);
 assert.equal(state.migrated,3);
 assert.equal(state.opened,3+invariants,'the committed migration validates each row invariant once, in a transaction of its own');
});

for(const [name,load,invariants] of [['inbox',async()=>migrateNotifications,0],['GEO',async()=>(await import('../src/geoPersistence.mjs')).migrateGeo,consistencyConstraintsOf('evimed_geo').length]]){
 test(`${name} scoped retry never waits for a standalone migration blocked behind its owner`,{timeout:2000},async()=>{
  const migrate=await load();
  const state=fakeDatabase({blockStandalone:true});
  await migrate(state.database);
  state.scoped=false;const standalone=migrate(state.database);
  state.scoped=true;await migrate(state.database);
  assert.equal(state.opened,3,'scoped work uses its own transaction rather than a blocked global promise');
  state.release();await standalone;
  assert.equal(state.opened,3+invariants);
  await migrate(state.database);
  assert.equal(state.opened,3+invariants,'committed migrations are reusable inside a scope');
  assert.equal(state.migrated,3);
 });
}
