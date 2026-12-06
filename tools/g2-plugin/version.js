// Picks the version for the next .ehpk build. Even Hub refuses to upload a
// version it already has, so every build gets a new one:
//
//   - VERSION=x.y.z overrides (must be higher than the last build).
//   - Otherwise the patch number of the higher of the template's version and
//     the last built version is raised. To jump major/minor, edit `version`
//     in app.template.json, e.g. to 0.2.0; the next build is then 0.2.1.
//
// The last built version lives in a git-ignored file next to build.sh, so
// building on the dashboard host never leaves a tracked file modified.
//
//   node version.js next <template.json> <last-version-file>   -> prints version
//   node version.js save <last-version-file> <version>          -> records it

const fs = require('node:fs');

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

function parse(v) {
  const m = SEMVER.exec(String(v ?? '').trim());
  if (!m) throw new Error(`not an x.y.z version: "${v}"`);
  return m.slice(1).map(Number);
}

function compare(a, b) {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

function nextVersion(templateVersion, lastVersion = null, override = null) {
  if (override) {
    parse(override);
    if (lastVersion && compare(override, lastVersion) <= 0) {
      throw new Error(`VERSION=${override} is not higher than the last build, ${lastVersion}`);
    }
    return override;
  }
  const base = lastVersion && compare(lastVersion, templateVersion) > 0 ? lastVersion : templateVersion;
  const [major, minor, patch] = parse(base);
  return `${major}.${minor}.${patch + 1}`;
}

function readLast(file) {
  try {
    const v = fs.readFileSync(file, 'utf8').trim();
    return v || null;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

if (require.main === module) {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === 'next') {
      const tpl = JSON.parse(fs.readFileSync(a, 'utf8'));
      process.stdout.write(nextVersion(tpl.version, readLast(b), process.env.VERSION || null) + '\n');
    } else if (cmd === 'save') {
      parse(b);
      fs.writeFileSync(a, b + '\n');
    } else {
      throw new Error('usage: version.js next <template.json> <last-file> | save <last-file> <version>');
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

module.exports = { nextVersion, compare };
