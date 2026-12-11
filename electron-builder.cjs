// 打包配置：pnpm dist:mac / pnpm dist:win，产物在 release/。应用 ID、产品名从 package.json 取（见 shared/brand.ts）
const pkg = require('./package.json');

module.exports = {
  appId: pkg.brand.appId,
  productName: pkg.name,
  // 发布：推送 v* 标签后由 GitHub Actions 打包并上传到草稿 Release，两个平台都成功后工作流自动发布（见 .github/workflows/release.yml）
  publish: { provider: 'github', releaseType: 'draft' },
  directories: {
    output: 'release/${version}',
    // build/ 放的是构建插件，打包资源（图标等）另放 resources/
    buildResources: 'resources',
  },
  files: ['out/**', 'package.json'],
  asar: true,
  // 收紧打包后的运行时能力：不能被当作 Node 运行、不接受调试 / NODE_OPTIONS 注入，只从校验过的 asar 加载代码
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    onlyLoadAppFromAsar: true,
    enableEmbeddedAsarIntegrityValidation: true,
    // 界面从 file:// 加载，保留 file 协议的默认权限
    grantFileProtocolExtraPrivileges: true,
    // 暂不加密 Cookie：ad-hoc 签名每次打包都不同，开启后每个新版本都会弹钥匙串授权并丢失登录状态
    enableCookieEncryption: false,
  },
  mac: {
    // dmg 给第一次安装；zip 是自动更新下载的更新包（latest-mac.yml 里两种都有，应用只取 zip）
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ],
    artifactName: '${productName}-mac-${arch}.${ext}',
    category: 'public.app-category.developer-tools',
    // 未购买 Apple 开发者证书：只做 ad-hoc 签名（Apple 芯片要求至少有签名才能运行）
    identity: '-',
    // hardened runtime 只在正式签名 + 公证时需要；ad-hoc 签名下开启可能导致启动失败
    hardenedRuntime: false,
  },
  // 文件名不带版本号：README 的下载链接用 releases/latest/download/<文件名>，始终指向最新版
  dmg: { artifactName: '${productName}-mac-${arch}.${ext}' },
  win: { target: [{ target: 'nsis', arch: ['x64'] }, { target: 'portable', arch: ['x64'] }] },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    artifactName: '${productName}-win-setup.${ext}',
  },
  portable: { artifactName: '${productName}-win-portable.${ext}' },
};
