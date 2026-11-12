import { readFile, appendFile } from 'node:fs/promises';
let log;
try { log = await readFile('/tmp/token-usage-tests.log', 'utf8'); } catch { process.exit(0); }
process.stdout.write(log);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `### Unit tests\n\n\`\`\`text\n${log.slice(-50000)}\n\`\`\`\n`);
const lines = log.split('\n');
const failures = [];
for (let i = 0; i < lines.length; i++) {
  if (/not ok|failureType:|^\s*(?:✖|×)|AssertionError|^\s*(?:error:|Error:)|npm error/.test(lines[i])) {
    failures.push(lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 35)).join('\n'));
    i += 34;
  }
}
if (failures.length) {
  const body = failures.join('\n').slice(0, 16000).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  console.log(`::error title=Unit test details::${body}`);
}
