const QvacForgePlugin = require('@qvac/sdk/electron-forge')

// What ships is package.json, dist/, qvac/ and production node_modules. Everything else stays out.
const KEEP = /^\/(package\.json|dist|qvac|node_modules)(\/|$)/

module.exports = {
  packagerConfig: {
    name: 'Offgrid',
    executableName: 'Offgrid',
    appBundleId: 'app.offgrid.desktop',
    appCategoryType: 'public.app-category.productivity',
    icon: 'build/icon',
    asar: false,
    ignore: (file) => file !== '' && !KEEP.test(file),
    extendInfo: { LSMinimumSystemVersion: '14.0' },
    // Ad-hoc signing: Apple silicon refuses to start unsigned code. Replace with a Developer ID to distribute.
    osxSign: false,
    win32metadata: { CompanyName: 'Offgrid contributors', ProductName: 'Offgrid', FileDescription: 'Offgrid' }
  },
  plugins: [new QvacForgePlugin({ logLevel: 'info' })]
}
