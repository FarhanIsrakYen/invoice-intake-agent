const { rmSync } = require('node:fs');
const { spawnSync } = require('node:child_process');

rmSync('dist', { recursive: true, force: true });
const result = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.build.json'], { stdio: 'inherit' });
process.exit(result.status ?? 1);
