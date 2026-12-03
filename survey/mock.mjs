import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

export async function mockDatabase(candidate) {
  const sql = await readFile(new URL('./sql/001_study.sql', import.meta.url), 'utf8');
  const grants = await readFile(new URL('./sql/002_supabase_permissions.sql', import.meta.url), 'utf8');
  const db = new PGlite();
  await db.exec('create role anon; create role authenticated; create role service_role;');
  await db.exec(sql);
  await db.exec(grants);
  await db.exec(await readFile(new URL('./sql/003_disclosure.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('./sql/004_research_export.sql', import.meta.url), 'utf8'));
  await db.query('select public.study_import($1::jsonb)', [JSON.stringify(candidate)]);
  await db.query(`insert into public.study_settings
    (version,questionnaire_version,consent_version,ai_consent_version,dataset_version,active,is_test,allow_live)
    values ('local-test','1','draft-1','draft-1',$1,true,true,true),
           ('mock-balance','1','draft-1','draft-1',$1,true,false,true)`, [candidate.version]);
  return db;
}

export async function mockServer(candidate, db) {
  let revision = 1;
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.apikey !== 'local-mock') {
      res.writeHead(401).end('{}');
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
      const routes = {
        active_docent_prompts: async () => ['docent_base', 'docent_context'].map(kind => ({
          kind, version: revision, body: `Mock prompt ${kind} revision ${revision}`,
        })),
        mock_revision: async () => ({ revision: ++revision }),
        study_action: async () => (await db.query(
          'select public.study_action($1,$2,$3::jsonb,$4) as data',
          [body.p_hash, body.p_action, JSON.stringify(body.p_data), body.p_test])).rows[0].data,
        study_export: async () => (await db.query(
          'select public.study_export($1,$2) as data', [body.p_version, body.p_test])).rows[0].data,
        study_import: async () => candidate.version,
      };
      const handler = routes[req.url.split('/').at(-1)];
      if (!handler) res.writeHead(404).end('{}');
      else res.end(JSON.stringify(await handler()));
    } catch (error) {
      console.error('Local mock SQL request failed', error.code || error.name);
      res.writeHead(500).end('{}');
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const data = JSON.parse(await readFile(new URL('./.local/candidate.json', import.meta.url), 'utf8'));
  const db = await mockDatabase(data);
  const server = await mockServer(data, db);
  const port = Number(process.env.SURVEY_MOCK_PORT || 8178);
  server.listen(port, '127.0.0.1', () => console.log('Local mock database on http://127.0.0.1:' + port));
}
