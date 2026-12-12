const { execFileSync } = require('node:child_process')
const { dirname, join } = require('node:path')
const { copyFileSync, writeFileSync } = require('node:fs')

// Runs in afterPack, before electron-builder signs the app. Ordinary local
// packages without the release configuration remain manual-install builds.
module.exports = function embedSparkle(resources, arch) {
  const { SPARKLE_SDK: sdk, SPARKLE_PUBLIC_KEY: key, MAC_BUILD: build } = process.env
  if (!sdk && !key && !build) {
    // Only a deliberately manual package can use the legacy DMG download path.
    writeFileSync(join(resources, 'manual-mac-updates'), 'Web2Term.dmg\n')
    return
  }
  if (arch !== 'arm64' || !sdk || !key || Buffer.from(key, 'base64').length !== 32 ||
      Buffer.from(key, 'base64').toString('base64') !== key || !/^[1-9]\d*$/.test(build) || !Number.isSafeInteger(Number(build))) {
    throw new Error('Expected arm64, SPARKLE_SDK, SPARKLE_PUBLIC_KEY and a positive integer MAC_BUILD')
  }
  const frameworks = join(dirname(resources), 'Frameworks')
  const framework = join(frameworks, 'Sparkle.framework')
  execFileSync('ditto', [join(sdk, 'Sparkle.framework'), framework])
  execFileSync('codesign', ['--verify', '--deep', '--strict', framework])
  copyFileSync(join(sdk, 'LICENSE'), join(resources, 'LICENSE-Sparkle.txt'))
  execFileSync('xcrun', ['clang', '-arch', arch, '-mmacosx-version-min=12.0', '-fobjc-arc', '-fmodules',
    '-bundle', '-undefined', 'dynamic_lookup', '-I', join(dirname(process.execPath), '../include/node'),
    '-F', sdk, '-framework', 'Foundation', '-framework', 'Sparkle', '-Wl,-rpath,@loader_path',
    '-o', join(frameworks, 'SparkleBridge.node'), join(__dirname, '../native/macos/SparkleBridge.m')], { stdio: 'inherit' })
  const plist = join(dirname(resources), 'Info.plist')
  execFileSync('plutil', ['-replace', 'CFBundleVersion', '-string', build, plist])
  execFileSync('plutil', ['-insert', 'SUPublicEDKey', '-string', key, plist])
  for (const [name, value] of Object.entries({ SUEnableAutomaticChecks: false, SUAllowsAutomaticUpdates: false,
    SURequireSignedFeed: true, SUVerifyUpdateBeforeExtraction: true })) {
    execFileSync('plutil', ['-insert', name, '-bool', String(value), plist])
  }
  execFileSync('plutil', ['-insert', 'SUSignedFeedFailureExpirationInterval', '-integer', '0', plist])
}
