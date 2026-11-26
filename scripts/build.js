/** Compilación de producción: comprueba la sintaxis y las importaciones, y genera dist/. */
import { cp, rm, readdir, readFile, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'public');
const out = path.join(root, 'dist');

const files = (await readdir(source, { recursive: true })).filter((f) => f.endsWith('.js'));
for (const f of files) {
  const full = path.join(source, f);
  execFileSync(process.execPath, ['--check', full], { stdio: 'inherit' });
  for (const [, spec] of (await readFile(full, 'utf8')).matchAll(/from '(\.[^']+)'/g)) {
    await stat(path.resolve(path.dirname(full), spec)); // falla si la importación no existe
  }
}
await rm(out, { recursive: true, force: true });
await cp(source, out, { recursive: true });
console.log(`dist/ generado (${files.length} módulos verificados).`);
