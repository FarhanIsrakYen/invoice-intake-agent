const ts = require('typescript');
const { spawn } = require('node:child_process');
const path = require('node:path');

let server;
let stopping = false;
let restarting = Promise.resolve();
const report = (diagnostic) => console.error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
const host = ts.createWatchCompilerHost('tsconfig.build.json', {}, ts.sys, ts.createSemanticDiagnosticsBuilderProgram, report, report);
const afterCompile = host.afterProgramCreate;
host.afterProgramCreate = (program) => {
  afterCompile(program);
  const hasErrors = ts.getPreEmitDiagnostics(program.getProgram()).some((d) => d.category === ts.DiagnosticCategory.Error);
  restarting = restarting.then(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      await new Promise((resolve) => { server.once('exit', resolve); server.kill(); });
    }
    if (!stopping && !hasErrors) {
      server = spawn(process.execPath, [path.resolve('dist/main.js')], { stdio: 'inherit' });
      server.on('error', (error) => console.error(error.message));
    }
  });
};
const watcher = ts.createWatchProgram(host);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopping = true;
    watcher.close();
    server?.kill();
  });
}
