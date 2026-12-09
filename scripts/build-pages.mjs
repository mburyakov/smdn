import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {cpSync, rmSync} from 'node:fs';

const root = fileURLToPath(new URL('../', import.meta.url));
for (const [directory, args] of [
    ['smdn-lib', ['ci']],
    ['smdn-lib', ['run', 'build']],
    ['examples/cards', ['ci']],
    ['examples/cards', ['run', 'build']],
    ['examples/rentals', ['ci']],
    ['examples/rentals', ['run', 'build']],
]) {
    execFileSync('npm', ['--prefix', directory, ...args], {cwd: root, stdio: 'inherit'});
}
const rentals = fileURLToPath(new URL('../examples/cards/dist/rentals/', import.meta.url));
rmSync(rentals, {recursive: true, force: true});
cpSync(fileURLToPath(new URL('../examples/rentals/dist/', import.meta.url)), rentals, {recursive: true});
