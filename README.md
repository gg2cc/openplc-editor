# Open PLC Editor - IDE

![GitHub stars](https://img.shields.io/github/stars/Autonomy-Logic/openplc-editor?color=fa6470)
![GitHub issues](https://img.shields.io/github/issues/Autonomy-Logic/openplc-editor?color=d8b22d)

<p align="center">
<img alt="draft-cover" src="assets/images/github-background.png">
</p>

## Running a preview version

In order to run the development version, clone the repository, and install dependencies via `npm`, you need network access.

You'll need the following tools:

- [Git](https://git-scm.com/)
- [NodeJS](https://nodejs.org/en/download/), version `22.x`

### Step by step

- Clone the repository locally and go to the project folder.

```bash
git clone https://github.com/Autonomy-Logic/openplc-editor.git

cd openplc-editor
```

- Install the dependencies

```bash
npm install
```

`npm install` also fetches the pinned tools named in `binary-versions.json`: STruC++ (into `node_modules/strucpp`) and
the HMI widget libraries from [openplc-hmi-widgets](https://github.com/Autonomy-Logic/openplc-hmi-widgets) (into
`vendor/hmi-widgets/`, checked against the pinned SHA-256). `npm run setup:strucpp` and `npm run setup:hmi-widgets`
fetch each one again. To try a local build of openplc-hmi-widgets instead of the pinned release, point the setup at it:
`OPENPLC_HMI_WIDGETS_DIR=<openplc-hmi-widgets>/dist npm run setup:hmi-widgets`.

- Run the development script

```bash
npm run dev
```

### Running tests

```bash
npm run test         # Unit tests (Jest, with coverage)
npm run test:watch   # Unit tests in watch mode (no coverage)
npm run test:e2e     # End-to-end tests (Playwright, builds the app first)
```

## SBC3562 Local IO

Runtime v4 builds in this fork assume the SBC3562 local IO plugin is enabled on
the target. Its fixed addresses are `%IX0.0` to `%IX1.7`, `%QX0.0` to
`%QX1.7`, buzzer `%QX2.0`, and LEDs `%QX3.0` and `%QX3.1`. The editor reserves
the required I/O image space but does not detect or install the plugin; the
target must have `huiz_3562_io.so` installed and enabled for the hardware to work.

## CAN TX frame enable

Each TX Frame has an optional **Enable PLC (BOOL)** address, for example `%QX10.0`.
Declare a located BOOL variable at that address in the PLC program:

```iecst
VAR
    canTxEnable AT %QX10.0 : BOOL := FALSE;
END_VAR
```

An empty address preserves existing transmission behavior. When configured, `FALSE`
suppresses transmission and `TRUE` permits the configured cyclic/on-change trigger.
Re-enabling does not reset the last send time or last transmitted payload: cyclic
frames wait until due, and on-change frames only send if the payload differs (or
has never been sent). The enable bit is not part of the CAN payload.

## Generic Serial

For an OpenPLC Runtime v4 target, create a **Remote Device** and select
**Serial**. This is raw byte communication, not Modbus RTU, and supports
RS232/RS485 hardware without a software mode selection.
The first serial device defaults to `/dev/ttyS3`, 115200 8N1 for EPC-TL3562-BU G1.
Additional devices retain `/dev/ttyUSB1`, `/dev/ttyUSB2`, etc. as editable
defaults, not discovered ports; set each to the actual target device path.
Existing saved configurations are not overwritten.
Configure the runtime's device path (e.g. `/dev/ttyS3` or `/dev/ttyUSB0`),
baud rate, parity, data/stop bits and PLC buffer addresses. As with Modbus,
selections update the configuration immediately and text/number edits update
when the field loses focus. Invalid configurations show an error and are not
applied. Save the project and compile/upload to deploy the changes.
The build includes `conf/serial.json` and the runtime enables its native plugin.
Each IO mapping includes a visible Chinese usage description for its buffer,
length, sequence, send trigger or status, including handshake and error meanings.
The serial parameters can optionally enable **DMX512 protocol**. Enabling it
immediately applies and locks the standard serial parameters to 250000 baud,
8 data bits, no parity and 2 stop bits. Disabling DMX512 keeps those values
but makes them editable again. This is a per-port TX configuration flag:
unchecked projects preserve the existing `serial.json` shape, while a checked
mapping emits `dmx512_enabled: true` with the standard parameters. Older
projects load with the option disabled. The editor only generates this flag;
the current Runtime does not implement DMX512 framing yet.
RX idle gap and TX write timeout have compact help icons; their Chinese explanations
appear on mouse hover or keyboard focus rather than occupying space below the
fields. Idle gap controls receive publication, while TX timeout bounds OS writes,
not the wait for a remote reply.

RS232 and RS485 both use standard serial parameter configuration and direct
reads/writes. The plugin does not query or configure RS485 driver direction
control, or manually toggle RTS/GPIO. Direction switching must already be handled
by the hardware or the target's existing driver configuration.
There are no mode selectors, RTS checkboxes or advanced settings.
For EPC-TL3562-BU G1, use `/dev/ttyS3`, 115200 8N1 and set SW7 to the
required physical interface (RS232 or RS485).
Older projects still load; obsolete mode and manual direction fields are
removed when parsed and are not included in generated runtime configuration.
The device path belongs to the runtime, not to the computer running the editor.
The runtime must include `build/plugins/libserial_plugin.so`.

With the default configuration, declare the following located variables:

```iecst
VAR
    serialRx AT %IB0 : ARRAY[0..63] OF BYTE;
    serialRxLength AT %IW0 : UINT;
    serialRxSequence AT %IW1 : UINT;
    serialTx AT %QB0 : ARRAY[0..63] OF BYTE;
    serialTxLength AT %QW0 : UINT;
    serialSend AT %QX0.0 : BOOL := FALSE;
    serialTxSequence AT %IW2 : UINT;
    serialStatus AT %IB64 : BYTE;
END_VAR
```

To send, fill `serialTx`, set `serialTxLength` (1..64) and raise `serialSend`.
Keep the trigger high and data unchanged until `serialTxSequence` changes.
Lower it for at least 10 ms and one PLC scan before the next request.
TX completion means OS acceptance, not a reply from the peer.

RX publishes after an idle gap (default 20 ms) or when the buffer is full.
`serialRxLength` gives the valid prefix and a changed `serialRxSequence` signals
a new chunk. It is a latest-value mailbox, not a lossless queue; protocol framing,
consistency checks, encoding and acknowledgments belong to the PLC application.
Sequences wrap at 65535. Status values are 0 OK, 1 disconnected/retrying,
2 invalid TX request, 3 journal full.

Reserve the configured addresses and do not share the physical port with Modbus,
the debugger or other applications. Up to eight independent serial ports are
supported. Raw Serial requires the native Runtime v4 plugin; it is not a
baremetal/Arduino or simulator transport.

## Releasing a New Version

The project uses GitHub Actions to automatically build and release new versions for all supported platforms (macOS, Windows, and Linux) in both x64 and ARM64 architectures.

### Creating a Release

To create a new release, simply create and push a new tag with the version number:

```bash
#(可选: 删除远程和本地 tag)
git push origin --delete v4.2.11-huiz0903
git tag -d v4.2.11-huiz0903

git tag v4.2.11-huiz0903
git push origin v4.2.11-huiz0903

git tag v4.2.0
git push origin v4.2.0
```

```bash
cd /home/ld/OpenPLC/openplc-editor
git tag -f v4.4.0-huiz1130
git push origin --force v4.4.0-huiz1130
```

This will automatically:
1. Build the application for all platforms (macOS, Windows, Linux) and architectures (x64, ARM64)
2. Sign and notarize the macOS builds
3. Create a GitHub Release with all artifacts attached
4. Generate release notes based on commits since the last release

### Version Naming

- Use semantic versioning: `vMAJOR.MINOR.PATCH` (e.g., `v4.2.0`)
- For pre-releases, add a suffix: `v4.2.0-beta`, `v4.2.0-alpha`, or `v4.2.0-rc1`
- Pre-release tags will be marked as pre-releases on GitHub

### Manual Workflow Trigger

You can also trigger the build workflow manually from the GitHub Actions tab without creating a release. This is useful for testing builds:

1. Go to Actions > Build and Release
2. Click "Run workflow"
3. Optionally specify a version number
4. Click "Run workflow"

Note: Manual triggers will build all artifacts but won't create a GitHub Release (releases are only created when pushing a tag).

## Documentation

Please go to the repository [wiki](https://github.com/Autonomy-Logic/openplc-editor/wiki) page to get instruction about the project.

## Project Management

Go to [project](https://github.com/orgs/Autonomy-Logic/projects/4) management page to see the current state of the project.

## Issues

Go to [issues](https://github.com/Autonomy-Logic/openplc-editor/issues) page to view the current state of issues in the project.

## 离线更新 strucpp
1. 从 https://github.com/gg2cc/STruCpp/releases 下载对应版本的 `.tgz`。
2. 使用 `--no-save --package-lock=false` 安装，避免把本机路径写入依赖清单：

```bash
cd /home/ld/OpenPLC/openplc-editor
npm install /home/ld/OpenPLC/package/strcpp/strucpp-1.0.0-huiz.tgz --no-save --package-lock=false
```

3. CI 发布必须使用仓库内的 `binary-versions.json` 和在线安装脚本，不要提交本地 `.tgz` 路径。

## 在线更新 strucpp
1. 修改 `binary-versions.json` 中的期望版本。
2. 强制重新安装：

```bash
cd /home/ld/OpenPLC/openplc-editor
npm run setup:strucpp -- --force
```

## License
The OpenPLC Editor is licensed under the GPLv3 (see [LICENSE](LICENSE)).
The baremetal runtime the editor builds into microcontroller firmware is dual-licensed: GPLv3 or a commercial licence. If you are using it in a commercial setting, you may need a commercial licence. Licences can be bought from the OpenPLC Editor (desktop or web) when you upload a program to the device.
Contributions require agreeing to the [Contributor License Agreement](CLA.md) by ticking its checkbox on the pull request; see [CONTRIBUTING.md](CONTRIBUTING.md).

## 使用国内镜像安装/更新依赖 Electron

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
npx electron --version
```

预期输出：`v45.5.0`

### 如果 Electron 单独缺失，可以只修复 Electron

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
  node node_modules/electron/install.js
npx electron --version
```

