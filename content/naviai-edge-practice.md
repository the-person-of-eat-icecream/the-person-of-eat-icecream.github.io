---
title: Tray 四边提取与双臂抓取位姿实践
date: 2026-12-09
category: 项目
summary: 记录我在 Tray 托盘双臂抓取场景下的视觉定位实践：基于实例分割 mask 与对齐深度，封装 Edge 四边边框 TCP 与 Quad 四边深度平面两套不依赖重型 6D 配准的纯算法 ROS Service，统一输出机器人基座系左右抓取位姿。
featured: false
---

前面三篇分别记录了三条不同的定位路线：WAPR 和 FoundationPose 走的是面向未见物体的 6D 模型配准，透明托盘走的是不依赖深度的纯 RGB 边缘与投影几何。回到产线里最常见的不透明泡沫托盘（白盘 `white_tray`、粉盘 `pink_foam_board`）时，问题又变成了另一个样子：深度相机能拿到还不错的盘面深度，但托盘里往往装着两块强反光黑屏，而且最终机械臂要的不是一个抽象的物体中心，而是**左右两条短边上稳定可用的双臂抓取 TCP**。

围绕这个需求，我在 `naviai_edge` 里先后试过边框点云 PCA（GeoGrasp 思路）、Mesh ICP、2D 四边拟合与深度平面，最后把最稳定的两条路线收口成了两套统一接口的纯算法 ROS Service。这篇记录两套算法的思路差异、踩过的坑，以及把一堆实验脚本整理成可测试服务的工程过程。

## 为什么收敛成两套互补的服务

早期围绕 Tray 识别试过几种方法：GeoGrasp 靠边框点云 PCA 自动搜两个相对短边抓取点，Mesh ICP 和 FoundationPose 依赖 CAD 模型配准。实际接进双臂抓取链路时发现，针对矩形泡沫托盘，并不需要每次都上重型三维模型配准——只要上游实例分割给出前景 mask，再配合对齐深度图，用几何方法就能又快又稳地算出双臂抓取点。

最终保留并封装进 `naviai_edge` 的是两套互补方案：

| 服务 | 核心模块 | 是否依赖托盘尺寸 | 返回位姿 | 核心思路 |
|---|---|---|---|---|
| **Edge 四边 TCP** | `naviai_edge_lib` | 需要（`tray_registry.yaml`） | `left`、`right`（BASE 系） | 外框减盘内屏幕切四条边带 → BASE 系四边点云 PCA + 异常边补全 |
| **Quad 四边平面** | `naviai_quad_lib` | 不需要 CAD 尺寸 | `tray`、`left`、`right`（BASE / Camera 系） | 2D 四边 RANSAC 精修 + 框内深度 RANSAC 平面 + 射线求交 |

两套方案各有侧重：Edge 更关注“避开盘内物体、从四条真实边框里把左右抓取点扣出来，并容忍单条边深度异常”；Quad 更轻量化，完全不依赖 CAD 尺寸和 PnP，只要托盘正面近似平面就能直接出三个 6D 位姿。

## 路线一：Edge 四边边框提取与双臂 TCP 求解

泡沫托盘里放着两块反光很强的黑色屏幕，深度图在屏幕区域容易空洞或跳变。如果直接把整张托盘 mask 对应的点云拿去做 PCA，屏幕点会把质心、高度和主方向一起拉偏。因此 Edge 路线的核心原则只有一句话：**外框减屏幕，只留四条边框**。

### 1. 外框精修与四条边带切分（`extract_edges.py`）

从上游 YOLO mask 出发，提取四条独立边带分三步：

1. **粗外框到精修四边形**：先对最大外轮廓凸包做多阈值 `approxPolyDP` 尝试拟合成 4 边形（失败再回退 `minAreaRect`），避免一开始就把透视梯形硬压成旋转矩形。粗四边形只提供四条边的初始位置，随后每条边只取**中段轮廓点**（主动避开四角的倒角、圆角和 mask 锯齿），用 Huber 权重 `fitLine` 加 MAD 残差过滤拟合真实直线，再由相邻直线求交得到有序四角 `TL / TR / BR / BL`。
2. **底边 RGB 梯度补修**：分割 mask 在托盘近侧底边经常因为厚度台阶被往外推偏，传入彩色图时会单独用 RGB 梯度在粗底边附近搜真实底沿。
3. **抠掉盘内屏幕切四边**：在盘内定位屏幕区域——一个屏就取该屏外框，两个屏则取两屏合并后的整体外接框作为内框。用外框减去内框，再按四角连线切成 `left`、`right`、`top`、`bottom` 四条独立边带 mask。

<figure>
<img src="/assets/projects/naviai-edge/border-mask.png" alt="托盘前景二值 mask，保留四周泡沫边框并挖空盘内两块黑色屏幕区域" loading="lazy" width="815" height="490" style="width:100%;max-width:680px;height:auto;display:block;margin-inline:auto">
<figcaption>挖空盘内两块屏幕后的边框前景 mask：只保留可用于抓取和几何拟合的四周泡沫边框区域。</figcaption>
</figure>

切分完成后叠加回彩色图，四条边带和最终落出的左右抓取点非常直观：

<figure>
<img src="/assets/projects/naviai-edge/four-edges-overlay.jpg" alt="Edge 四边提取结果叠加在泡沫托盘彩色图上，绿、粉、紫、黄四色标出左右上下四条边带，盘内两块黑屏被完整避开，左右短边标出 L_TCP 与 R_TCP 抓取点和方向箭头" loading="lazy" width="855" height="580" style="width:100%;max-width:855px;height:auto;display:block;margin-inline:auto">
<figcaption>Edge 四边提取与抓取点可视化：四色区域分别为切分出的四条边框带，盘内黑屏被完全排除，左右短边中心标注 L_TCP / R_TCP 抓取位置与边方向。</figcaption>
</figure>

### 2. BASE 系点云投影与异常边补全（`tray_tcp.py`）

拿到四条边带 mask 后，分别把对应区域的对齐深度反投影到相机系，再乘手眼外参 `T_base_cam` 转到机器人 `BASE` 坐标系。每条边单独做点云 PCA，得到三维中心和主轴方向：

<figure>
<img src="/assets/projects/naviai-edge/edge-pointclouds-pca.png" alt="机器人 BASE 坐标系下四条托盘边框的三维点云散点图与各边中心标记，分别以蓝、绿、紫、粉区分 left、right、top、bottom 四条边" loading="lazy" width="1200" height="960" style="width:100%;max-width:760px;height:auto;display:block;margin-inline:auto">
<figcaption>BASE 坐标系下的四边点云与各边中心（left / right / top / bottom）：将边框深度单独反投影后，能清晰看到托盘外沿的起伏与空间位置。</figcaption>
</figure>

接下来并不是简单把左右边点云均值当抓取点，因为现场经常出现某一条边被部分遮挡、或者深度边缘跳变把中心高度拉歪的情况。我在 `compute_left_right_tcp_xy_from_projected_lines()` 里加了多层保护：

- **高度一致性校验（center-z outlier check）**：如果某条边的中心 `z` 明显偏离其他边（默认阈值 `15 mm`），直接标为不可信边；
- **水平投影分组与平行度检查**：把四条边投影到 BASE 系的 `xy` 平面，分成两组近似平行的对边，按间距区分长边组和短边组，同时检查组内两条边的夹角（超过 `3°` 判定为退化）；
- **分级几何补边**：正常模式未退化时直接由四线求交得左右短边中点；一旦检测到单边异常、夹角退化或分组失败，自动进入 `integrated completion` 或 `split-failure compensation`，利用 `config/tray_registry.yaml` 中登记的实测尺寸（如白盘 `0.4521 × 0.3607 m`、粉盘 `0.5447 × 0.3736 m`）由可信边推补出缺失边；
- **构造双臂抓取坐标系**：在左右短边中点构造右手正交抓取姿态（统一朝向消除 PCA 主轴正负号二义性），输出 `left`、`right` 的 `[x, y, z, qx, qy, qz, qw]`。

## 路线二：Quad 四边拟合 + 深度平面位姿

Edge 路线需要配置每种托盘的长宽尺寸，并且依赖四条边带本身都有足够的边框宽度。如果换了一种新托盘、不想维护尺寸表，或者只需要快速拿到“托盘中心 + 左右短边中点”三个位姿，Quad 路线（`naviai_quad_lib`）会更轻便。

### 1. 2D 四边 RANSAC 与颜色 mask 补救（`quad_rectify.py`）

对输入的二值 mask 做闭运算并取最大外轮廓后，先用 `minAreaRect` 得到初始粗框，再对四条边分别做真 RANSAC 直线筛选（只用 RANSAC 找内点，再把内点交给 `cv2.fitLine` 精修），相邻四线求交恢复出 `TL / TR / BR / BL` 四个 2D 角点；传入彩色图时同样支持在粗四边形内侧用 RGB 梯度修一次底边。

另外针对 `pink_foam_board` 这类颜色辨识度高的托盘，模块内置了 `color_mask_in_bbox()`：当上游分割 mask 质量不佳或残缺时，可以直接在 YOLO 检测框内用 HSV 颜色阈值把粉色托盘前景重新捞出来，作为兜底输入。

### 2. 框内深度平面 + 相机射线求交（`tray_pose_3d.py`）

Quad 路线最有意思的一点是**不做四角 PnP，也不需要任何 CAD 尺寸**：

1. 在拟合出的 2D 四边形内部采样有效深度点，反投影到相机系后用 RANSAC 拟合托盘表面平面（默认内点阈值 `3 mm`）；
2. 把三个 2D 关键像素——四边形中心、左短边中点 `(TL + BL) / 2`、右短边中点 `(TR + BR) / 2`——转成相机射线，直接与拟合出的 3D 平面求交，得到三个三维原点；
3. 旋转矩阵由几何方向直接拼出：顶边 `TL → TR` 在平面上的投影方向定为 `X` 轴，平面法向翻转到大致朝向相机（并结合上一帧做符号平滑防抖）定为 `Z` 轴，再由 `Y = Z × X` 正交化。

这样一次计算就同时给出 `T_cam_tray`、`T_cam_left`、`T_cam_right`（三者旋转一致，平移分别落在托盘中心和左右短边中点），再按配置 `output_frame` 决定原样输出相机系，还是左乘 `T_base_cam` 转到机器人 `BASE` 系。

这里有一个实操时容易踩的坑，我专门写进了代码注释里：**Quad 的 `X` 轴定义是图像顶边 `TL → TR`，并不是 CAD mesh 自身的 `X` 轴**。如果拿它和 FoundationPose 的输出结果直接对比，偏航角常常会差约 90°；接入下游机械臂任务前，需要把坐标系约定对齐。

## 工程化收口：纯算法传图式 ROS Service

回头看 `scripts/edge_det/` 目录，能清楚看到算法迭代留下的痕迹——从最早的 `box_tcp_1camora_clean.py`，一路长出了 `groove_fill`、`depth_restore`、`left_right_medium`、`上下矫正左右` 等十几个脚本。这类脚本在现场调参很快，但一旦要接进正式机械臂框架，问题就全冒出来了：脚本里既订阅相机话题、又调用 YOLO、又查 TF，换台机器或离线复现一帧报错非常痛苦。

整理 `naviai_edge` 时，我把两套核心逻辑分别抽进 `src/naviai_edge_lib/` 和 `src/naviai_quad_lib/`，对外统一封装成两套**纯算法传图式 ROS Service**：

```text
上游调度 / 客户端
  -> 传入 color_image + aligned depth_image + items[] (label / bbox / mask)
  -> /naviai_edge/tray_tcp_service   或   /naviai_edge/quad_pose_service
  -> 复用同一套 naviai_manip_srvs/PoseEst.srv
  -> 返回 obj_poses[] (BASE 系或相机系位姿) + 自动落盘叠加调试图
```

几个让联调省心很多的设计细节：

- **不绑死在线依赖**：两个服务端都不订阅实时相机、不内置 YOLO、不查实时 TF 或 `CameraInfo`；内参 `K` 和固定外参 `T_base_cam` 统一由 YAML 指定路径（兼容 `.npz` / `.npy` / `.txt` / `.json`），同名参数仍可用 ROS 私有参数覆盖。
- **深度单位自动推断**：根据图像类型与数值范围自动区分 `uint16` 毫米（× 0.001）和 `32FC1` 米，避免上下游改深度格式时静默放大一千倍。
- **空请求默认回退**：请求里 `color_image` 和 `depth_image` 都留空时（例如直接 `rosservice call /naviai_edge/quad_pose_service "{}"`），服务端自动去读 `data/current/{rgb,depth,masks}/` 里的默认样例，并忽略 `*_vis.png` 预览图，方便无相机环境下秒级冒烟测试。
- **离线单元测试**：`tests/test_tray_tcp_pose_service.py` 和 `tests/test_quad_pose_service.py` 用轻量 fake ROS message 覆盖了标签解析、样例查找、YAML 覆盖、深度尺度推断以及空请求回退流程，不启动 ROS Master 就能跑完回归。

## 适用边界与小结

两套服务在实际使用中也有各自的边界：

- **Edge 四边 TCP** 依赖四周边框有较完整的对齐深度点云和 `tray_registry.yaml` 里的实测尺寸，优势是能把盘内黑屏等杂物干净挖掉，且对单边深度异常有补边容错；
- **Quad 四边平面** 不依赖 CAD 尺寸、对盘面局部深度空洞容忍度更高，但它依赖两个前提：托盘正面近似一块平面，且 2D 四边形已经准确贴合真实外框——如果分割 mask 边缘本身歪斜，射线求交出的短边中点也会跟着偏移。

把这四篇实践连在一起看，不同托盘其实各自对应了最顺手的解法：有 CAD 且追求通用泛化时交给 WAPR 或 FoundationPose；透明吸塑托盘深度失效时回到纯 RGB 边缘投影；而装有反光屏幕、需要直接出双臂左右抓取点的不透明托盘，用 `naviai_edge` 这种“分割 mask + 几何精修 + 对齐深度”的轻量服务，落地最快也最容易排查问题。
