const bcrypt = require('bcryptjs');

if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
  throw new Error('Run this command in an interactive terminal so the password can be entered without echo.');
}

let password = '';
let finished = false;
process.stdout.write('Administrator password (hidden): ');
process.stdin.setRawMode(true);
process.stdin.resume();

process.stdin.on('data', async chunk => {
  if (finished) return;
  const input = chunk.toString('utf8');

  if (input.includes('\u0003')) {
    finished = true;
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.write('\nCancelled.\n');
    return;
  }

  for (const character of input) {
    if (character === '\r' || character === '\n') {
      finished = true;
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write('\n');

      if (!password) {
        process.stderr.write('Password cannot be empty.\n');
        process.exitCode = 1;
        return;
      }
      if (Buffer.byteLength(password, 'utf8') < 12 || Buffer.byteLength(password, 'utf8') > 72) {
        process.stderr.write('Use an administrator password between 12 and 72 UTF-8 bytes.\n');
        process.exitCode = 1;
        return;
      }

      try {
        const hash = await bcrypt.hash(password, 12);
        process.stdout.write(`ADMIN_PASSWORD_HASH=${hash}\n`);
      } catch (error) {
        process.stderr.write(`Unable to generate password hash: ${error.message}\n`);
        process.exitCode = 1;
      }
      return;
    }

    if (character === '\u007f' || character === '\u0008') {
      password = password.slice(0, -1);
    } else {
      password += character;
    }
  }
});
