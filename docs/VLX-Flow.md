# VLX-Flow 实时图传联调

手机在“实时视频”下方提供 **VLX-Flow 画面观察**。开始后，手机把已组帧的 HEVC 码流交给中转服务。FFmpeg 把画面转为 H.264，发布到本机 MediaMTX。HTTP-FLV 服务从本机 RTSP 读取 H.264，封装成连续的 FLV 视频流。OmAI 通过 HTTPS 拉取这路视频，模型描述与告警经中转返回手机。

## 配置中转端

在 Windows PC 上准备 Python 3.11+、FFmpeg（支持 HEVC 解码、`libx264` 和 FLV 封装，加入 `PATH`）、MediaMTX 和有 `VLX-Flow-1.5-10B` 权限的 OmAI 凭据。以下示例将 MediaMTX 的 `rtspAddress` 配为 `127.0.0.1:18554`，允许中转发布和本机 FLV 服务读取 `/neo2`。公网只需提供 HTTPS 视频入口，RTSP 端口留在本机。[MediaMTX 安装说明](https://mediamtx.org/docs/kickoff/install)

通过现有 HTTPS 反向代理或 ngrok 将公网 HTTPS 的视频请求转发至 `http://127.0.0.1:8080`，保留原始请求路径。若旧的 HLS 服务占用 `8080`，给 FLV 选择另一个空闲端口并相应调整代理。启动 `mediamtx.exe` 后，在项目根目录打开 PowerShell，将下面的域名换成实际公网地址。

```powershell
python -m pip install -r tools/vlx_flow_requirements.txt

$streamDir = [guid]::NewGuid().ToString('N')
$env:VLX_SOURCE_URL = "https://<公网域名>/video/$streamDir/live.flv"
$env:VLX_FLV_INPUT_URL = 'rtsp://127.0.0.1:18554/neo2'
$env:VLX_FLV_HOST = '127.0.0.1'
$env:VLX_FLV_PORT = '8080'

$env:OM_REALTIME_WS_URL = 'wss://api.om-ai.com/kernel-rs/v1/realtime/sessions'
$omKey = Read-Host '输入 OmAI API Key' -AsSecureString
$env:OM_API_KEY = [System.Net.NetworkCredential]::new('', $omKey).Password
Remove-Variable omKey
$env:VLX_SOURCE_TYPE = '1'
$env:VLX_RTSP_PUBLISH_URL = 'rtsp://127.0.0.1:18554/neo2'
$env:VLX_BRIDGE_HOST = '127.0.0.1'
$relayToken = Read-Host '输入中转令牌（手机填写同一个值）' -AsSecureString
$env:VLX_BRIDGE_TOKEN = [System.Net.NetworkCredential]::new('', $relayToken).Password
Remove-Variable relayToken
python tools/vlx_flow_bridge.py
```

`VLX_SOURCE_URL` 是中转生成拉流地址的基础 URL。使用 HTTPS、随机目录和以 `.flv` 结尾的文件名，不带查询参数。每次观察开始，中转保留同一目录，在 `.flv` 扩展名前添加本轮独有的后缀，将生成的完整地址交给 OmAI。持有本轮地址即可请求相应视频，请将其作为凭据保管。`VLX_RTSP_PUBLISH_URL` 供中转发布，`VLX_FLV_INPUT_URL` 供 FLV 服务读取。两者指向同一条本机流。启用 RTSP 鉴权时分别填写有发布权限和有读取权限的地址，凭据只在运行时提供。

配置 `VLX_FLV_INPUT_URL` 后，启动中转的同一条命令会同时启动 HTTP-FLV 服务。需要单独排查本机读取与封装时，可以先停止中转，再用相同的 FLV 配置运行 `python tools/vlx_flow_http_flv.py`，并通过独立的发布端提供测试视频。独立诊断时使用 `VLX_SOURCE_URL` 中填写的完整地址，不附加每轮后缀。

手机可沿用现有 USB 转发。通过移动网络连接时，同一公网 HTTPS 端口可同时承接两条路径。代理将 `/bridge` 的 WebSocket 升级请求转发至 `127.0.0.1:8765`，传递中转令牌所在的 `Authorization` 请求头。视频按 `/video/` 目录前缀匹配，保留完整原始路径转发至 `127.0.0.1:8080` 并关闭响应缓冲，这样每轮生成的新文件名都会被转发。手机填写 `wss://<公网域名>/bridge`。若使用局域网直连中转，将 `VLX_BRIDGE_HOST` 设为手机可达的本机网卡地址。`VLX_BRIDGE_PORT` 默认 `8765`。

若租户发放了不同的完整 Realtime 地址，以租户地址为准。中转服务直接使用所填的地址。

如果本机 HTTP 代理导致 OmAI 的 WebSocket 握手超时，且直连实测可用，在启动中转前设置 `$env:VLX_OM_DIRECT = '1'`。该选项只影响中转到 OmAI 的 WebSocket 连接。

实时模式默认 `VLX_SOURCE_TYPE=1`。观察已有直播源时，清除 `VLX_RTSP_PUBLISH_URL` 和 `VLX_FLV_INPUT_URL`，将 `VLX_SOURCE_URL` 指向该源。观察已经上传的录像时，另将 `VLX_SOURCE_TYPE` 设为 `2`。这两种模式均可独立运行中转。

**回退到现有 HLS 时**，保留手机和本机 RTSP 发布配置，让代理转发到原来的 HLS 服务。运行 `Remove-Item Env:VLX_FLV_INPUT_URL` 清除本机 FLV 服务配置，将中转的 `VLX_SOURCE_URL` 改回已验证的公网 `.m3u8` 地址并重启中转。HLS 播放列表和分片请求都要转发到原 HLS 服务。

## 手机上验证

1. 用 DevEco Studio 构建并安装此分支。连接 Neo 2，确认“实时视频”区域已经出画。手机连接无人机 Wi-Fi 后，还需要有可访问中转端的网络路径，例如可用的蜂窝数据。
2. 在 **VLX-Flow 画面观察** 填写中转 WebSocket 地址和中转令牌。局域网示例是 `ws://<手机可访问的中转主机>:8765`。中转令牌对应 `VLX_BRIDGE_TOKEN`。
3. 先试“连续用简短中文描述画面中的主要变化”，点击 **开始观察**，确认实时预览旁能看到描述。测试事件时，停止后换成“当有人首次走入画面时，用一句中文报告其位置和动作。画面无变化时保持静默。”
4. 用可控的入画、离画和静默段对照面板记录，观察漏报、误报、重复报告以及从可见事件到手机收到报告的时延。面板时间是手机收到事件时的本地时间。
5. 点击 **停止** 关闭会话。离开页面、断开飞机或切到后台也会关闭观察。模型输出只出现在观察面板中。

## 小艺事件拍摄演示

配置可接收本次无人机图传的正式 VLX-Flow 中转后，返回小艺并说「当我拿起手机打电话时，给我拍一组特写镜头」或「等我挥手，给我拍个特写」。云端根据口令生成拍摄方案、触发条件和观察提示。地面状态满足起飞条件时，App 先起飞悬停。画面里没有人时先寻人，有人后自动构图。App 在普通悬停时备好第一段运镜的参数，再让你点选主体。确认后进入两分钟的观察窗口。事件命中时，App 核对当前跟踪的主体编号，沿用该锁定启动第一段运镜。

手机开始传图后，小艺先显示“正在等待云端取流”。使用内置 HTTP-FLV 中转时，本轮取流连接持续接收有效视频约一秒，且主体跟踪和飞行状态就绪后，小艺才提示“云端已开始取流，请做动作”。最后一个已确认的取流连接关闭后，提示退回等待重新取流；视频停滞也会撤下动作提示。

小艺显示云端 VLM 生成的一句观察提示，App 将同一句发给 VLX-Flow。例如，打电话的条件可以写成“仅当拍摄主体手持手机贴在耳边时，回复‘事件已发生，开始运镜’”。App 收到这句固定回报后，检查实时画面、主体跟踪和飞行状态，启动预先确认的运镜，每轮最多一次。条件指定由拍摄主体做出动作时，如果候选框中还有其他人，App 会继续等待。等待中可以取消。退出页面、落地或断开中转会结束本轮观察。联调时使用 `tools/vlx_flow_bridge.py`。

## 定位问题

| 现象 | 检查位置 |
| --- | --- |
| 中转连接失败 | 手机连上飞机后到中转主机的路由、WebSocket 地址和令牌 |
| 中转在等待视频 | 手机是否出画，中转帧数是否增长，FFmpeg 是否收到参数集与随机访问帧。启动观察后，可在 PC 用 `ffprobe -rtsp_transport tcp rtsp://127.0.0.1:18554/neo2` 验证本地发布 |
| 平台创建会话失败或持续等待首帧 | 核对 Realtime WebSocket 地址、API Key、模型权限、FLV 服务的本机 RTSP 读取权限，以及公网 HTTPS 是否将正确的 `.flv` 路径转到该服务 |
| 画面可见但报告慢 | 分别核对本地发布、HTTPS 代理是否缓冲连续响应、OmAI 回报时间 |

### 在 PC 留取一次停帧样本

在服务空闲时，给现有中转的启动环境加上 `VLX_STALL_CAPTURE_DIR`，指向本地新的空目录，再用原配置启动中转。例如在 PowerShell 中设置 `$env:VLX_STALL_CAPTURE_DIR = Join-Path $env:LOCALAPPDATA ("Neo2/diagnostics/stall-captures/" + [guid]::NewGuid())`。启动日志出现 `Stall capture armed` 后，打开手机的「VLX-Flow 画面观察」。地面停桨即可复测。

PC 会在内存中暂存 FFmpeg 的原始 HEVC 输入。首次正常出帧后，如果输出连续 4 秒没有增长，就留取停顿前的关键帧及可用参数集，一直采集到首次恢复后 5 秒。出现容量上限、超时或会话提前结束时，清单会标明结束原因。未出现停顿时，关闭观察即丢弃缓存。每个采集目录只保存一次，短视频及每批数据的时间记录保存在本机的 `capture/input.hevc` 和 `capture/manifest.json`。样本可能包含镜头内的人物画面。

取得样本后，运行 `python tools/vlx_stall_replay.py "<采集目录>/capture"`。工具按记录的写入时间在本机运行原始组和相邻帧修正组，列出换序位置、参考帧错误数和 FFmpeg 的输出停顿。判定时查看输入仍打开期间的输出、停顿前后是否有关键帧，以及样本末尾尚未恢复的时长。原始组复现停顿且修正组明显改善，才支持将该停顿归因于乱序。清单中的 `recovery_sent` 表示 PC 已向手机发出恢复提示，飞机是否收到关键帧请求需对照手机日志。

- [OmAI Realtime WebSocket API](https://s.apifox.cn/46c7cae8-f2d7-4780-a960-e531d6c5eaa8/9598749m0)
- [VLX-Flow 官方示例](https://github.com/om-ai-lab/VLX-Flow/tree/main/examples)
