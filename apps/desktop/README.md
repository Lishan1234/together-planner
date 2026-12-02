# 桌面待办浮窗

## Windows

Windows 版使用 WinForms 和 Microsoft Edge WebView2，加载线上「一起安排」的同一个待办视图。托盘菜单可以显示或隐藏置顶浮窗、收起为小胶囊，并可为当前 Windows 用户启用原网页上的「桌面浮窗」按钮。Windows 直接使用原账号和云端待办。首次在浮窗里需要单独登录。

使用 .NET 10 SDK 和 `tar` 构建。Windows 与 macOS 均可打包。

```sh
npm run build:desktop:windows
npm run build:desktop:windows -- --arch arm64
```

默认分别生成 `outputs/TodoFloat-Windows-x64.zip` 和 `outputs/TodoFloat-Windows-arm64.zip`，包含对应架构的 .NET 运行时和[使用说明](Windows-使用说明.txt)。解压整包后双击 `TodoFloat.exe`。目标电脑需要 [WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/#download-section)。

## macOS

使用系统 AppKit 与 WebKit 的独立菜单栏应用。手动打开应用只注册菜单栏，不自动加载网页或弹出浮窗；点击网页上的「打开待办浮窗」按钮，才会按显式请求显示。菜单栏「显示」也是用户主动打开入口。没有新增账户或数据存储；登录及任务保存仍由原网页完成。窗口宽约 400、高约 600，最小高度 460，可拖动、调整大小并记住位置；旧版高度 430 的位置记录不会恢复。采用系统 floating 层级，切换普通应用后继续显示，可在各桌面与全屏辅助空间使用。

点击「收起」时，实际隐藏 WKWebView，窗口变为约 130 × 40 的胶囊，仅显示「待办」和「展开」，不显示任务标题、数量或其他任务内容。菜单栏图标始终使用通用符号，可显示、隐藏、折叠、展开或退出；窗口关闭按钮只隐藏窗口，通过菜单栏可以恢复。折叠状态与窗口位置会在本机记住。

```sh
node scripts/build-desktop.mjs
open outputs/Todo浮窗-线上.app
# 随后在网页中点击「打开待办浮窗」；应用启动本身不会弹窗。
```

默认构建位置是项目的 `outputs/Todo浮窗-线上.app`，可通过 `--output /绝对路径/Todo浮窗.app` 更改。不创建开机启动项，不安装额外软件，不修改线上数据。

构建时传入 `--url http://127.0.0.1:4173/` 可把本地演示地址设为这个应用包的允许来源；运行时 `--url` 参数优先于应用包配置。启动后等待网页按钮打开，菜单栏可主动恢复浮窗。

本地隔离演示：先启动项目原有预览服务，并构建允许该来源的应用包；本地网页使用 `togethertodo-demo`，演示包的应用标识独立于线上版。

```sh
node scripts/preview-diet.mjs
node scripts/build-desktop.mjs --url http://127.0.0.1:4173/
open outputs/Todo浮窗-演示.app
# 在 http://127.0.0.1:4173/ 的网页中点击「打开待办浮窗」。
```

也可指定自己的 HTTP(S) 页面：`open -n outputs/Todo浮窗-线上.app --args --url https://example.com/together/`。程序不接受 `file:`、`javascript:` 或带用户名密码的地址。线上网页使用 `togethertodo://open?url=<编码后的 HTTPS 地址>` 发起请求。默认线上包接受一起安排的两个 CloudBase 域名，并在浮窗内加载主站的 Todo 视图，沿用同一登录会话。自定义地址和演示包按各自配置的来源校验。URL 事件早于应用完成启动时会暂存，随后再加载并显示；重复打开应用本身不显示窗口。WebView 仅允许当前来源内导航；外部 HTTP(S) 链接与新窗口通过系统浏览器打开。没有原生 JavaScript 桥，不绕过 TLS 校验。用户登录保存在系统 WebKit 的本应用网站数据中，与普通浏览器会话独立。

浮窗仍可能被系统安全界面、其他更高层级窗口或具体投屏工具的窗口选择规则影响。需要隐藏任务时，点击「收起」或菜单栏「隐藏待办浮窗」；没有添加截屏阻止或隐藏提示等功能。

应用菜单支持 Command+Q 退出；窗口关闭仍只隐藏，菜单栏可以恢复。URL 协议只传当前应用页面地址，不传任务内容或用户数据。

网页卡片为 2×2 四格当前任务，可在小窗内新增待办、调整权重、选格随机或手动选择、编辑、完成与清空。权重 1–100，随机允许重复并排除其它格占用任务。四格状态由原服务保存；本机演示包需要本地预览服务运行，示例数据仅在内存中。正式数据使用需要先发布共享服务与网页更新，再以线上地址构建桌面包。
