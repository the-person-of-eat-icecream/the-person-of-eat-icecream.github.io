---
slug: fdpose-practice
title: FoundationPose 位姿
date: 2026-11-30
categories: ["视觉感知"]
summary: 记录我对 FoundationPose 的架构梳理与工程实践：拆解统一有模型/无模型的算法网络架构与机器人分层服务架构，在 Orin 上与 WAPR 同台测试，并用示教关系计算双臂抓取目标。
---

<div class="post-lead">
<img class="post-lead-visual" src="/assets/projects/fdpose/target-object.png" alt="适用目标物体：产线频繁换型、甚至无 CAD 模型的任意不透明刚体（盒体、托盘、零件）" width="1600" height="520">
<p class="post-lead-main">面对产线上<strong>频繁换型、甚至缺少 CAD 模型</strong>的新物体，本文拆解零样本 6D 位姿基础模型 <strong>FoundationPose</strong> 的统一算法架构与机器人 <strong>ROS V2 分层服务实践</strong>——无需针对新物体重新训练，通过“单次低频定位 + 离线示教关系复用”直接驱动双臂抓取。</p>
<ul>
<li><strong>吃透统一架构</strong>：完整拆解有模型/无模型双入口、RefineNet 迭代修正、ScoreNet 两级对比评分与跟踪支路；</li>
<li><strong>边缘端真实对比</strong>：给出 Jetson Orin 上与 WAPR 同台测试的平移一致性与耗时代价；</li>
<li><strong>工程链路可复用</strong>：无状态 ROS V2 位姿服务配合 <code>T_object_tcp</code> 示教矩阵，换新物体无需改动运动链路。</li>
</ul>
<div class="post-lead-cta">
<a href="#模型与算法架构">先看模型与算法架构 →</a>
<a href="#在-orin-上的同台测试">看 Orin 同台实测</a>
<a href="#工程分层架构与机器人接入">看机器人服务架构</a>
</div>
</div>

## 它是什么

FoundationPose 是 NVIDIA 发表在 CVPR 2024（Highlight）的工作，统一的 6D 位姿估计与跟踪基础模型。给定一个新物体，它支持两种模式：

- <strong>有模型模式</strong>：提供物体 CAD 模型
- <strong>无模型模式</strong>：只提供少量参考照片

两种模式共享同一套位姿估计流程，测试时都能直接用于训练阶段从未见过的物体，无需微调。它在 BOP 榜单上拿过基于模型的未见物体位姿估计第一名，项目页的口号是"统一 6D 位姿估计与跟踪"。

对机器人应用来说，"无模型模式"是真正有价值的差异。真实场景里大量物体根本没有可用的 CAD 模型——一个托盘、一个定制零件、货架上随便什么商品。WAPR 这类方法在这一步就被卡住了，而 FoundationPose 只要对物体拍几张照片就能开工。

## 模型与算法架构

FoundationPose 把"有模型 / 无模型"以及"位姿估计 / 连续跟踪"收进同一套架构，整体可以拆成四个顺序衔接的模块和一条复用的跟踪支路：

<figure>
<img src="/assets/projects/fdpose/model-architecture.png" alt="FoundationPose 统一 6D 位姿估计与跟踪架构图，展示有模型与无模型双入口、初始位姿生成、RefineNet 迭代修正、ScoreNet 两级层级对比评分以及帧间跟踪支路" loading="lazy" width="1600" height="920" style="width:100%;height:auto">
<figcaption>FoundationPose 算法与网络架构：有模型 CAD 网格与无模型神经物体场汇入统一渲染接口，下游共享 RefineNet 迭代修正与 ScoreNet 跨假设对比评分；连续跟踪直接复用 RefineNet。</figcaption>
</figure>

<strong>1. 统一物体表示（有模型与无模型的桥梁）。</strong> 这是整套架构最核心的抽象。有模型模式下，程序对 CAD 网格做居中归一化与尺度统计，直接用 `nvdiffrast` CUDA 光栅化渲染；无模型模式下，程序先从少量多视角参考图构建以物体为中心的神经物体场（Neural Object Field，隐式几何 SDF + 颜色场），再由它合成任意新视角 RGB-D 或提取纹理网格。无论走哪条入口，下游网络面对的都是同一种新视角渲染视图（裁剪后的 RGB 与归一化 XYZ 坐标图），整个框架因此统一。

<strong>2. 初始位姿假设生成（Register）。</strong> 首帧注册没有历史位姿可用，平移与旋转分开初始化：平移取目标掩码中心 `(uc, vc)` 与掩码内有效深度中值 `zc`，经相机内参逆矩阵 `K⁻¹` 反投影得到初始 3D 中心；旋转则在二十面体球面上均匀采样至少 40 个相机视角，叠加固定步进的面内旋转，再结合物体对称先验做聚类去重，生成 `N` 组覆盖全空间的初始位姿假设。

<strong>3. Render-and-Compare 位姿修正网络（RefineNet）。</strong> 对每个假设，程序按当前位姿渲染视图 `A`，并在真实观测图上同框裁剪出 `B`（两者均包含 RGB 与归一化 XYZ 通道）。网络先用权重共享的 ResNet 编码器 `encodeA` 分别提取 `A`、`B` 的局部特征，沿通道拼接后经融合网络 `encodeAB` 降采样到 512 维，再展平为空间 Token 并加上位置编码；随后特征分叉进入两个解耦的 Transformer 头——`trans_head` 预测平移增量 `Δt ∈ R³`，`rot_head` 预测旋转增量 `ΔR`（轴角或 6D 旋转表示）。平移与旋转在相机坐标系下解耦更新，重渲染后再进入下一轮，默认循环迭代 `K` 轮（部署中通常取 3～5 轮）。

<strong>4. 两级层级对比评分网络（ScoreNet）。</strong> 多个假设都完成精修后，需要挑出最贴合真实观测的一个。FoundationPose 没有对每个假设孤立打分，而是采用两级对比结构：第一级在单个假设内部对 `(Aᵢ, Bᵢ)` 做共享编码、特征融合与组内多头自注意力，将每个候选压缩为 512 维对齐特征向量；第二级把全部 `N` 个候选向量堆叠成 `(N, 512)` 序列，通过跨假设多头自注意力 `att_cross` 让所有候选互相比较，再经线性层输出相对置信度 `score_logit`。选出最高分假设并还原网格中心偏移，即可输出最终位姿 `T_camera_object`。

<strong>5. 同构的 6D 跟踪支路（Track）。</strong> 进入连续帧跟踪后，流程会完全跳过球面采样与多假设评分：先对当前深度图做腐蚀和双边滤波去噪，直接以上一帧缓存的位姿 `T_(t-1)` 作为单一起点，送入同一个 `RefineNet` 做少量迭代更新。由于候选数从几十个降到 1 个，跟踪阶段的推理速度远快于首帧注册。

<strong>训练数据与 WAPR 的对照。</strong> 为了让上述两套网络在未见物体上直接零样本泛化，FoundationPose 借助 3D 模型库、大语言模型和扩散模型自动扩充物体纹理与场景，生成大规模合成训练数据。对照上一篇的 WAPR：两者都是"初始候选 → 渲染对比修正 → 评分选择"的三段式，但 WAPR 依赖显式 CAD 模型，用对称感知数据与角度平衡损失强化大角度修正（仅需 12 个初始候选）；FoundationPose 则通过神经物体场换来无模型能力，用 Transformer 与跨假设对比评分做泛化，并且把首帧注册与连续跟踪统一在同一套网络权重里。

## 在 Orin 上的同台测试

我在 Orin 边缘设备上，用自采的白色泡沫托盘数据把两者放在同一条件下测过一轮。输入一致：RGB-D 图像、相机内参、托盘三维模型，并使用已提供的目标掩码（不现场检测）。

| 方法 | 推理配置 | 位姿估计耗时 | 托盘平移结果 |
|---|---|---|---|
| WAPR | TensorRT，OpenGL 渲染 | 预热后约 <strong>0.367 s</strong> | (10.63, 82.51, 798.05) mm |
| FoundationPose | TensorRT，nvdiffrast CUDA 渲染 | 约 <strong>9.847 s</strong> | (7.54, 89.33, 804.98) mm |

两条结果先看平移：三个方向的差异都在 10 mm 以内，考虑到这是两种完全不同的方法、不同的渲染管线，这个一致性其实相当不错——两者都收敛到了托盘附近正确的位置上。

耗时差距则大得多：同为 TensorRT 后端、同样输入 CAD 模型，FoundationPose 的单帧注册比 WAPR 慢了一个数量级。结合上面的架构就能看明白原因：FoundationPose 在首帧注册时要在球面上生成数十个初始旋转假设，逐个做多轮渲染对比修正，再把全部候选送进跨假设评分网络横向比较，单帧总渲染和前向次数远高于 WAPR 的 12 个候选（若切换到无模型模式，还需要额外构建神经物体场）。作为参照，同一台设备上 WAPR 现场生成检测框和掩码的完整流程（31 个候选）合计约 8.5 s——也就是说，<strong>一次 FoundationPose 的首帧位姿注册，大致相当于 WAPR 从检测到位姿的整套流程</strong>。

当然要说明边界：这是单场景、单帧的初步对比，没有真实位姿真值，耗时统计口径也以各自日志为准。它说明的是量级差异，不是精确排名。详细的对比实验（更多物体、跟踪模式、精度统计）我会在后面的记录里补上。

## 工程分层架构与机器人接入

Orin 上的测试回答了"快不快、准不准"，更实际的问题是：位姿估计怎么稳定地接进真实机器人系统，又不会把相机、分割、模型推理和机械臂动作揉成一团。在我的机器人项目里，FoundationPose 被封装成一个独立的 ROS V2 位姿服务 `FDPose`，整条链路按职责切成四层：

<figure>
<img src="/assets/projects/fdpose/system-architecture.png" alt="FDPose 机器人位姿服务与工程分层架构图，展示感知与前置服务层、编排与客户端层、FDPose V2 无状态位姿服务以及任务示教与控制层四层解耦设计" loading="lazy" width="1600" height="840" style="width:100%;height:auto">
<figcaption>FDPose 工程分层架构：感知前置服务、编排客户端、无状态 ROS V2 位姿服务与上层任务/示教严格解耦，单次低频定位即可支撑多步双臂抓取。</figcaption>
</figure>

各层的边界是刻意划清的：

- <strong>感知与前置服务层</strong>：相机驱动提供硬件对齐的 RGB-D 与标定内参；实例分割服务（YOLO）按目标标签输出等尺寸前景掩码；面对反光或暗色物体时，还可在中间接入可选的深度补全服务。
- <strong>编排与客户端层</strong>：对上提供两个入口——`FdposePipeline` 负责编排 Mesh 加载、分割、可选深度补全与位姿估计，支持串行或将分割与深度补全并行执行，本身不碰相机也不碰任务调度；如果调用方已经拿到 RGB-D 和 Mask，则可以直接使用 `FdposeClient` 绕过 Pipeline 访问位姿服务。客户端强制显式深度单位（整数按毫米、浮点按米，不靠数值猜尺度），并且服务异常直接向上抛出，不把调用失败伪装成"未检出"。
- <strong>FDPose V2 无状态位姿服务层</strong>：对外暴露两个独立 ROS Service——`/fdpose_v2/load_mesh` 负责按资产注册表 `registry.yaml` 或外部路径加载、卸载 Mesh 缓存；`/fdpose_v2/pose_estimation` 负责单次位姿估计。请求进入核心推理前会先过两道保护：一是按掩码外接框外扩 40 px 做 ROI 裁剪以压缩计算区域，二是检查前景像素数、有效深度区间（0.05～3.0 m）和有效像素占比，拦截坏掩码或深度空洞。核心推理使用 `nvdiffrast` CUDA 光栅化配合 PyTorch / TensorRT 引擎（默认 3 轮修正），并由独立的 `debug_writer` 原子保存原始输入、3D 轴框叠加图与可选三联对比图。
- <strong>任务、示教与控制层</strong>：FDPose 服务端只做 Mesh 管理与单帧位姿估计，不积累跨请求状态，也不存任何示教或运动逻辑——出了问题，每次请求的输入输出都能独立复现。坐标系转换、示教关系加载与双臂调度全部留在上层任务模块里。

<figure>
<img src="/assets/projects/fdpose/box-pose.jpg" alt="FoundationPose 对桌面药盒的 6D 位姿估计结果，绿色三维包围框贴合盒体边缘，红绿蓝三轴标出物体坐标系" loading="lazy" width="820" height="540" style="width:100%;max-width:820px;height:auto;display:block;margin-inline:auto">
<figcaption>FoundationPose 实测 6D 位姿估计结果：绿色三维包围框贴合桌面盒体边缘，三色轴线表示估计出的物体坐标系（T_camera_object）。</figcaption>
</figure>

坐标系约定统一为 <strong>T_A_B 表示"坐标系 B 到坐标系 A 的变换"</strong>。位姿服务返回的 T_camera_object 要进机器人基座系，走的是标定链路：

```text
T_base_object = T_base_waist @ T_waist_camera @ T_camera_object
```

相机外参、腰部关节、FDPose 输出三段拼接，每一段来源明确，误差或标定问题都能定位到具体环节。

## 用示教记住"怎么抓"

物体位姿由 FDPose 给出，机械臂位姿由控制器给出，剩下的问题是：<strong>机械臂相对物体该怎么摆</strong>。这个问题不需要在线求解——示教一次，记成相对关系。

示教流程：把机械臂移到示教位置，工具实时调用 FDPose 估计当前物体位姿，同时从 TF 树读取 TCP 位姿（或由控制器显式传入 BASE 系下的位姿），两者相乘取逆，得到物体到 TCP 的相对变换 T_object_tcp，保存为一份 npz 并登记到任务的 task.yaml。

关系用语义命名，比如 left_approach、left_grasp、right_retreat；执行顺序由 workflow 表达，不写进文件层级。双臂并行抓取就是一个典型的 workflow：

```yaml
workflow:
  - name: first
    parallel:
      - left_first
      - right_first
```

执行时，目标计算只剩一次矩阵乘法：

```text
T_base_tcp_target = T_base_object_now @ T_object_tcp
```

也就是说，昂贵的位姿估计每个场景只做一次，之后左右臂的每一个抓取目标都只是保存的相对关系乘上当前物体位姿。接近 10 s 的 FoundationPose 在这个框架下刚好落位：它承担的是"低频、高价值"的首次定位，高频的部分不再需要它。

这层设计也让零样本能力真正变成刚需：产线上的物体换来换去，不可能每个都重新训练。mesh 走注册表管理，label 与分割结果对应即可接入；换一个物体，补一份模型和几条示教关系，链路本身不用动。执行前还有一道安全习惯——先跑只计算不运动的模式，人工确认左右臂位置、姿态和差值都对，再让机械臂真动。

## 接下来继续做什么

这篇文章先立住框架。接下来的实验计划：

- 补全官方样例和自采数据的完整实验记录，包括检测、位姿估计和跟踪三种模式
- 测试<strong>无模型模式</strong>：只给参考照片不给 CAD 模型，看精度和耗时掉多少
- 与 WAPR 做更系统的对比：一致的输入、后端和计时口径下，覆盖更多物体和对称性案例
- 验证跟踪模式在机器人抓取过程中的表现

两种路线各有代价：WAPR 用"必须提供模型"换来了速度，FoundationPose 用速度换来了"什么都能定位"。把它们放在同一个场景里反复对照，比单独评测任何一个都更能看清各自适合的位置。
