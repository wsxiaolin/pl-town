import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';

function workspaceRoot(): string {
  let directory = __dirname;
  while (true) {
    const manifest = join(directory, 'package.json');
    if (existsSync(manifest)) {
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      if (Array.isArray(pkg.workspaces)) return directory;
    }
    const parent = dirname(directory);
    assert.notEqual(parent, directory, 'could not locate the npm workspace root');
    directory = parent;
  }
}

test('npm workspaces share one root lockfile with matching dependency declarations', () => {
  const root = workspaceRoot();
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  for (const workspace of manifest.workspaces as string[]) {
    const pkg = JSON.parse(readFileSync(join(root, workspace, 'package.json'), 'utf8'));
    assert.equal(
      existsSync(join(root, workspace, 'package-lock.json')),
      false,
      `${workspace}: a nested lockfile lets dependency bots update a tree npm ci never uses`,
    );
    assert.ok(lock.packages[workspace], `${workspace}: missing root lockfile entry`);
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      assert.deepEqual(
        lock.packages[workspace][field] ?? {},
        pkg[field] ?? {},
        `${workspace}: ${field} must stay in sync with the root lockfile`,
      );
    }
  }
});
