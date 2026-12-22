#!/usr/bin/env node
/** Offline packaging check. Run with TEST_PG_URL and TEST_REDIS_URL pointing at disposable localhost services. */
import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, rm, rename, symlink, readdir, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
const source = resolve(fileURLToPath(new URL("..", import.meta.url)));
let root;
const env = { ...process.env, NODE_OPTIONS: "--max-old-space-size=768" };
function run(args) {
  return execFileSync(process.execPath, args, { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
for (const name of ["TEST_PG_URL", "TEST_REDIS_URL"]) {
  const url = new URL(env[name]);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), name + " must use localhost");
  if (name === "TEST_REDIS_URL") assert.equal(url.pathname, "/4", "Redis must use DB 4");
}
root = await mkdtemp(join(tmpdir(), "pkg-task-"));
try {
  for (const name of [
    "package.json",
    "tsconfig.base.json",
    "apps/api",
    "packages/contracts",
    "tools/install-database.mjs",
    "tools/install-sessions.mjs",
  ])
    await cp(join(source, name), join(root, name), {
      recursive: true,
      filter: (path) => !/(?:^|\/)(?:node_modules|dist|data)(?:\/|$)/.test(path),
    });
  await cp(join(source, "node_modules"), join(root, "node_modules"), { recursive: true });
  await rm(join(root, "node_modules/@yourtask/contracts"), { recursive: true, force: true });
  await symlink("../../packages/contracts", join(root, "node_modules/@yourtask/contracts"));
  for (const name of await readdir(join(source, "tools/database-postgres/node_modules")))
    await cp(join(source, "tools/database-postgres/node_modules", name), join(root, "node_modules", name), {
      recursive: true,
    });
  run(["node_modules/typescript/bin/tsc", "-p", "packages/contracts/tsconfig.build.json"]);
  const worker = `import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const [databaseType,sessionType]=process.argv.slice(2);
for(const name of databaseType==='postgres'?['better-sqlite3','bindings','file-uri-to-path']:['pg','@yourworkspace/postgres'])assert.throws(()=>require.resolve(name));
if(sessionType==='integrated')assert.throws(()=>require.resolve('@redis/client'));
const {testConfig}=await import('./apps/api/dist/config.js');
const {createApp}=await import('./apps/api/dist/app.js');
const {execFileSync}=await import('node:child_process');
let admin,dbName,restoredName,app;
const namespace='pkg_task_'+process.pid+'_'+Date.now();
const config=testConfig({sessionType,databasePath:process.cwd()+'/task.db',seedTestData:true,attachmentsPath:process.cwd()+'/attachments',...(sessionType==='redis'?{sessionUrl:process.env.TEST_REDIS_URL,sessionNamespace:namespace}:{})});
try{
 if(databaseType==='postgres'){
  const {Client}=await import('pg');admin=new Client({connectionString:process.env.TEST_PG_URL});await admin.connect();
  dbName='pkg_task_'+process.pid+'_'+Date.now();await admin.query('CREATE DATABASE '+dbName);
  const url=new URL(process.env.TEST_PG_URL);url.pathname='/'+dbName;config.databaseUrl=url.href;
 }
 const commandEnv={...process.env,NODE_ENV:'test',YOURTASK_PROFILE:'test',YOURTASK_DATABASE_TYPE:databaseType,YOURTASK_DATABASE_PATH:config.databasePath,YOURTASK_DATABASE_URL:config.databaseUrl||'',YOURTASK_SESSION_TYPE:sessionType,YOURTASK_SESSION_URL:config.sessionUrl,YOURTASK_SESSION_NAMESPACE:config.sessionNamespace};
 for(const extra of [[],['--seed']])execFileSync(process.execPath,['--conditions','development','--import','tsx','apps/api/scripts/migrate.ts',...extra],{env:commandEnv,stdio:'pipe'});
 app=await createApp({config});
 const health=await app.inject({method:'GET',url:'/health'});assert.equal(health.statusCode,200,health.body);
 const login=await app.inject({method:'GET',url:'/api/v1/auth/login'});assert.ok(login.statusCode<400,login.body);
 const {openDatabase,orm}=await import('./apps/api/dist/db/index.js');
 const {createSessionRepository}=await import('./apps/api/dist/auth/installed-sessions.js');
 const db=openDatabase(config.databasePath,config.databaseUrl);
 try{
  // Use the existing seeded user to satisfy integrated session foreign keys.
  const user=await db.prepare('SELECT id FROM users LIMIT 1').get();assert.ok(user);
  const repository=createSessionRepository(orm(db),config);
  try{
   await repository.ready();
   const record={id:namespace,userId:user.id,tokenHash:namespace,csrfToken:namespace,method:'password',mfa:false,userAgent:'packaging',ip:'127.0.0.1',createdAt:Date.now(),lastSeenAt:Date.now(),expiresAt:Date.now()+60000,revokedAt:null};
   await repository.insert(record);assert.equal((await repository.find(namespace)).userId,user.id);
   assert.equal(await repository.revoke(user.id,namespace),1);const revoked=await repository.find(namespace);assert.ok(!revoked||revoked.revokedAt!==null);
  }finally{await repository.close();}
 }finally{await db.close();}
 if(admin&&process.env.TEST_PG_BIN){
  const url=new URL(config.databaseUrl);
  const pgEnv={...process.env,PGHOST:url.hostname,PGPORT:url.port,PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGDATABASE:dbName};
  const dump=process.cwd()+'/roundtrip.pgdump';
  execFileSync(process.env.TEST_PG_BIN+'/pg_dump',['--format=custom','--no-owner','--no-acl','--file',dump],{env:pgEnv,stdio:'pipe'});
  restoredName=dbName+'_restore';await admin.query('CREATE DATABASE '+restoredName);
  execFileSync(process.env.TEST_PG_BIN+'/pg_restore',['--single-transaction','--exit-on-error','--no-owner','--no-acl','--dbname',restoredName,dump],{env:pgEnv,stdio:'pipe'});
  const {Client}=await import('pg');
  const target=new URL(config.databaseUrl);target.pathname='/'+restoredName;
  const left=new Client({connectionString:config.databaseUrl}),right=new Client({connectionString:target.href});
  try{await left.connect();await right.connect();for(const table of ['users','tickets','sessions']){
   const query='SELECT row_to_json(t) AS row FROM '+table+' t ORDER BY id';
   assert.deepEqual((await left.query(query)).rows,(await right.query(query)).rows);
  }}finally{await left.end();await right.end();}
  console.log(databaseType+'/'+sessionType+' PostgreSQL dump/restore data roundtrip passed');
 }
 console.log(databaseType+'/'+sessionType+' compiled runtime health/login/session CRUD passed');
}finally{
 await app?.close();
 if(sessionType==='redis'){
  const {createClient}=await import('@redis/client');const client=createClient({url:process.env.TEST_REDIS_URL});await client.connect();
  for await(const keys of client.scanIterator({MATCH:'yourtask:{'+namespace+'}:sessions:*'}))if(keys.length)await client.del(keys);
  await client.close();
 }
 if(admin){if(restoredName)await admin.query('DROP DATABASE '+restoredName+' WITH (FORCE)');if(dbName)await admin.query('DROP DATABASE '+dbName+' WITH (FORCE)');await admin.end();}
}
`;
  await writeFile(join(root, "runtime-smoke.mjs"), worker);
  await mkdir(join(root, "omitted"));
  for (const database of ["integrated", "postgres"])
    for (const sessions of ["integrated", "redis"]) {
      for (const suffix of ["", "-wal", "-shm"]) await rm(join(root, "task.db" + suffix), { force: true });
      run([join(source, "tools/install-database.mjs"), "--root", root, "--type", database]);
      run([join(source, "tools/install-sessions.mjs"), "--root", root, "--type", sessions]);
      run(["node_modules/typescript/bin/tsc", "-p", "apps/api/tsconfig.build.json"]);
      run([join(source, "tools/install-database.mjs"), "--root", root, "--type", database]);
      run([join(source, "tools/install-sessions.mjs"), "--root", root, "--type", sessions]);
      const omitted = [
        ...(database === "postgres"
          ? ["better-sqlite3", "bindings", "file-uri-to-path"]
          : ["pg", "@yourworkspace/postgres"]),
        ...(sessions === "integrated" ? ["@redis/client"] : []),
      ];
      try {
        for (const name of omitted) {
          await mkdir(join(root, "omitted", name, ".."), { recursive: true });
          try {
            await rename(join(root, "node_modules", name), join(root, "omitted", name));
          } catch (error) {
            if (error.code !== "ENOENT") throw error;
          }
        }
        for (const name of [
          "sdk-postgres-async-transport",
          "sdk-postgres-migration-ledger",
          ...(database === "postgres" ? ["sqlite"] : ["postgres", "postgres-migrations"]),
        ])
          await assert.rejects(access(join(root, "apps/api/dist/db", name + ".js")));
        console.log(run(["runtime-smoke.mjs", database, sessions]).trim());
      } finally {
        for (const name of omitted)
          try {
            await rename(join(root, "omitted", name), join(root, "node_modules", name));
          } catch (error) {
            if (error.code !== "ENOENT") throw error;
          }
      }
    }
} catch (error) {
  // Child stderr can include connection URLs. Keep connection strings out of diagnostics.
  let message = String(error.stderr || error.message);
  for (const name of ["TEST_PG_URL", "TEST_REDIS_URL"]) message = message.replaceAll(env[name], "[test connection]");
  console.error(message.replace(/(?:postgres(?:ql)?|rediss?):\/\/[^\s'"]+/g, "[test connection]"));
  process.exitCode = 1;
} finally {
  await rm(root, { recursive: true, force: true });
}
