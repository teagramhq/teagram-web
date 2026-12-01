import {execFileSync as runCommand} from 'node:child_process';
import {readFileSync as readFile} from 'node:fs';
import {grantedStartupBytesAllowance} from './policy.mjs';

function parseEntries(text, source) {
  let entries;
  try {
    entries = JSON.parse(text);
  } catch{
    throw new Error(`${source} startup allowance JSON is invalid`);
  }
  if(!Array.isArray(entries)) throw new Error(`${source} startup allowance must be a JSON array`);
  return entries;
}

function readBaseEntries(baseSha, gitPath, execFileSync) {
  const tree = execFileSync('git', ['ls-tree', '-z', baseSha, '--', gitPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const entries = tree.split('\0').filter(Boolean);
  if(!entries.length) return [];
  if(entries.length !== 1) throw new Error('base startup allowance path has multiple entries');

  const [metadata, path] = entries[0].split('\t');
  const [mode, type] = metadata.split(' ');
  if(path !== gitPath || type !== 'blob' || !['100644', '100755'].includes(mode)) {
    throw new Error('base startup allowance path is not a regular file');
  }

  return parseEntries(execFileSync('git', ['show', `${baseSha}:${gitPath}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  }), 'base');
}

export function readStartupBytesAllowance({
  reportRequiresBase,
  baseSha,
  filePath,
  gitPath,
  readFileSync = readFile,
  execFileSync = runCommand
}, failures) {
  if(!reportRequiresBase) return 0;
  if(!baseSha) {
    failures.push('startup bytes allowance base commit is missing');
    return 0;
  }

  try {
    const headEntries = parseEntries(readFileSync(filePath, 'utf8'), 'head');
    const baseEntries = readBaseEntries(baseSha, gitPath, execFileSync);
    return grantedStartupBytesAllowance(headEntries, baseEntries);
  } catch(error) {
    failures.push(`startup bytes allowance could not be verified: ${error.message}`);
    return 0;
  }
}
