import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
for (const [directory, args] of [
    ['smdn-lib', ['ci']],
    ['smdn-lib', ['run', 'build']],
    ['examples/cards', ['ci']],
    ['examples/cards', ['run', 'build']],
]) {
    execFileSync('npm', ['--prefix', directory, ...args], {cwd: root, stdio: 'inherit'});
}
