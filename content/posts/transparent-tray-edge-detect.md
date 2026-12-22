---
slug: transparent-tray-edge-detect
title: 边缘检测
date: 2026-12-09
categories: ["视觉感知"]
summary: 记录我在透明吸塑托盘上的 6D 定位实践：在 3D 建模困难、深度图失效且 YOLO 难以稳定训练的条件下，回到纯 RGB 边缘检测与投影几何，从基础四边法演进到叠盘三边与法向高度差求解。
---

<div class="post-lead">
<img class="post-lead-visual" src="/assets/projects/transparent-tray/target-object.png" alt="适用目标物体：透明与强反光规则吸塑托盘（单盘与货架多层叠放），仅需单帧 RGB 与已知物理尺寸" width="1600" height="520">
<p class="post-lead-main">针对透明吸塑托盘<strong>深度图失效、难做 3D 建模、YOLO 标注易漂移</strong>的问题，本文采用<strong>单帧纯 RGB 边缘检测 + 三维投影几何</strong>直接恢复 6D 位姿——<strong>无需深度相机、无需训练数据、无需 GPU</strong>，覆盖桌面单盘与多层货架叠盘场景。</p>
<ul>
<li><strong>绕开透明材质死穴</strong>：不依赖点云和神经网络权重，仅靠 OpenCV 边缘提取与已知托盘物理尺寸先验；</li>
<li><strong>三种演进路线一次讲清</strong>：从桌面单盘四边法，演进到叠盘顶面三边法与货架三边高度差法；</li>
<li><strong>边界诚实可追溯</strong>：条件病态或存在歧义时主动拒出，失败帧同样留存分步过程图便于排查。</li>
</ul>
<div class="post-lead-cta">
<a href="#整体架构">先看整体架构 →</a>
<a href="#三种方法对应三种现场视角">对比三种现场方法</a>
<a href="#离线对照与工程边界">查看实测对照与边界</a>
</div>
</div>

## 为什么不用 3D 建模，也不训 YOLO

拿到透明托盘后，最自然的想法还是套现有工具链：要么做 3D 建模走 WAPR / FoundationPose，要么标一批数据训一个 YOLO 分割或关键点模型。实际踩下来，两条路都有硬伤：

- <strong>3D 建模和深度相机两头受阻</strong>：透明吸塑托盘通体透光、局部强反光，结构光和双目深度相机打上去会出现大面积空洞与深度漂移；同时托盘薄壁凹凸结构复杂，现场又经常多层叠放，既很难扫出干净的三维网格，也很难让依赖 RGB-D 渲染对比的 6D 估计模型稳定收敛。
- <strong>YOLO 难标也难泛化</strong>：透明物体几乎没有固定颜色和纹理，画面里看到的其实是它<strong>背后的东西</strong>——放在白色桌面、灰色金属货架、里面垫了粉色衬板、或者叠了不同层数，视觉外观完全不同。标注员肉眼拉框都容易在反光和重影里漂移，换一套灯光或工位，模型表现就会明显掉点。

换个角度看，透明托盘并不是完全“隐形”的。它在外沿有成型的塑料折边和厚度叠加，不管背景怎么变，外轮廓在灰度梯度上往往还能拉出几条比较直的边；更重要的是，<strong>托盘的物理长宽和相机内参都是已知的刚性先验</strong>。

既然几何先验是硬的，不如绕开深度图和神经网络，直接从单帧 RGB 图像里找最可靠的边缘直线，再通过投影几何与 PnP 恢复出相机坐标系下的位姿 `tray2cam`（以及机器人基座系下的 `tray2base`）。整个流程只依赖 OpenCV、NumPy 和 PyYAML，不需要深度学习权重，也不需要 GPU。

## 整体架构

整套方案按“共用边缘底座 → 三条场景检测支线 → 三维投影几何求解 → 双模式工程封装”四段拆解，算法核心不绑定 ROS，既支持离线单帧回放，也能直接挂接在线相机节点：

<figure>
<img src="/assets/projects/transparent-tray/architecture.png" alt="透明托盘边缘检测与 6D 位姿估计架构图，展示输入与共用边缘底座、三条场景检测支线、三维投影几何与 PnP 位姿求解、双模式运行态与过程留痕归档" loading="lazy" width="1600" height="920" style="width:100%;height:auto">
<figcaption>透明托盘纯 RGB 边缘检测与 6D 位姿估计整体架构：共用预处理与 RANSAC+Huber 直线拟合底座支撑三条场景检测支线，汇入统一投影几何与 PnP 求解，并在工程层保留显式拒出与全过程归档。</figcaption>
</figure>

## 共用的边缘底座：先把透明轮廓抠出来

不管后面走哪一种几何求解，第一步都是把透明托盘微弱、易断的边缘从背景和内部纹理里提出来。项目里把这部分抽成了共用的 `preprocess_edges()` 和 `find_external_contours()`：

```text
彩色图像
  -> 灰度化
  -> CLAHE 局部对比度增强（拉出透明折边的微弱明暗）
  -> 高斯模糊去噪
  -> Canny 边缘检测
  -> 形态学闭运算（接上反光造成的局部断边）
  -> 提取外轮廓（RETR_EXTERNAL）
```

实际看一眼 Canny 结果，就能直观理解透明托盘为什么难处理：

<figure>
<img src="/assets/projects/transparent-tray/canny-edges.png" alt="透明吸塑托盘 ROI 区域内的 Canny 边缘图，内部密集的凹槽、加强筋和反光与外轮廓交织" loading="lazy" width="546" height="621" style="width:100%;max-width:440px;height:auto;display:block;margin-inline:auto">
<figcaption>透明托盘 ROI 内的 Canny 边缘：内部凹槽、加强筋和局部反光会产生大量碎边，外沿也常出现断口。</figcaption>
</figure>

如果直接拿最小二乘去拟合边缘点，内部纹理和货架杂边很容易把直线拉歪。因此直线拟合统一做成了 `robust_line()`：<strong>RANSAC 抽样初选 + 3 轮 Huber 权重（`cv2.DIST_HUBER`）迭代重拟合</strong>，同时硬性校验内点数量、内点比例和沿直线方向的点集跨度——支持不够或跨度太短直接拒出，宁可这一帧失败，也不把歪线送进后面的几何求解。

## 三种方法，对应三种现场视角

项目并没有只写死一种算法，而是在现场不同摆法和相机视角下，逐步长出了三个独立入口（各自维护独立 YAML 配置，不能互相混用参数）：

### 1. 基础四边法

最直接的思路，适用于<strong>单盘放置、托盘上口四周边缘基本完整可见</strong>的场景（例如白色桌面）。

程序先自动搜索或按手动框裁剪出目标区域，用面积和旋转矩形长宽比筛出外轮廓，补全局部浅缺口后将轮廓点分给四条边分别拟合，再四线求交拿到四个角点，最后结合实测长宽与相机标定做 PnP 输出上口中心的 `tray2cam`。配置开启 `infer_missing_edge` 时，部分缺边场景也允许用三条观测边推算第四边。

<figure>
<img src="/assets/projects/transparent-tray/four-edge-result.jpg" alt="基础四边法在透明托盘上的检测可视化，红色自动裁剪框内绿色四边贴合托盘外缘，中心绘出红绿蓝位姿坐标轴" loading="lazy" width="760" height="545" style="width:100%;max-width:760px;height:auto;display:block;margin-inline:auto">
<figcaption>基础四边法可视化示意：红框为自动定位的裁剪区域，绿线为拟合出的四条外边，中心为 PnP 求解后的托盘坐标系。</figcaption>
</figure>

它的局限在货架场景里很快暴露出来：托盘一摞叠在一起时，外轮廓往往和货架立柱或底座粘连，近侧边又被多层透明壁的重影干扰；更重要的是，单纯拟合出一个平面矩形，<strong>无法判断它对应的是最上层还是整摞的投影</strong>。

### 2. 叠盘顶面三边法

为了解决近侧边不可靠的问题，第二版思路转向<strong>只观测顶面的远侧上边和左右两条侧边</strong>。

流程复用四边法的预处理和候选轮廓，对与周围结构粘连的大轮廓先做开运算断连，再对远侧上边和左右侧边分别筛除离群点并重拟合，交出顶面远侧两个角点；默认配置 `pose_source: three_edges` 下，不再硬搜近侧第四边，而是直接用三条顶面边、相机内参和已知长宽推算近侧边和四角点，再做 PnP。

<figure>
<img src="/assets/projects/transparent-tray/stack-head-result.jpg" alt="叠盘顶面三边法在多层透明叠盘上的检测可视化，绿线拟合远侧上边与左右侧边交出 TL 与 TR，并按实测长宽推算顶层近侧边 BL 与 BR，中心绘出红绿蓝位姿坐标轴" loading="lazy" width="930" height="600" style="width:100%;max-width:930px;height:auto;display:block;margin-inline:auto">
<figcaption>叠盘顶面三边法可视化示意：由顶面远侧上边与左右侧边交出 TL/TR，按实测长宽直接推算顶层近侧边 BL/BR 并求解 PnP，绕开下方多层透明叠边的重影干扰。</figcaption>
</figure>

这套做法避开了近侧叠层重影，但仍然强依赖<strong>远侧上边清晰可见</strong>。一旦整摞托盘推得靠里、远侧贴近货架背板，或者相机俯角把远侧上边挤到画面边缘，补全轮廓拟合就会失败。

### 3. 整摞三边与高度差法

货架叠盘真正最稳定的图像特征，其实不是顶面四边，而是<strong>整摞托盘的左右外沿</strong>和<strong>整摞最底部的下边缘</strong>。第三种方法索性围绕这三条最稳的实测边重建顶层位姿：

1. <strong>提取主体并防粘连</strong>：对原图去畸变、做对比度增强和 Canny，用形态学开运算与底部支撑排除策略把托盘主体从货架、底座支架里剥离出来。
2. <strong>只取上段拟左右边</strong>：从主体轮廓的上段（默认 `side_start_ratio: 0.08` 到 `side_end_ratio: 0.68`）逐行取左右最外侧点分别拟合左右直线，刻意避开整摞下部转角和工装支架对侧边方向的干扰。
3. <strong>取底部连续段拟下边缘</strong>：在轮廓底部中央区域找连续的真实边缘段拟合整摞下边缘（结果图中画成红色，只代表绘图颜色，不要求托盘本身带颜色）。
4. <strong>分层回退与歧义拒绝</strong>：如果全图轮廓与货架粘连过重，依次尝试局部主体轮廓、局部 Canny 边段回退和全 ROI 边线组合回退；全图回退会检查边缘支持、内外纹理和货架排除，遇到多组候选得分接近时直接拒绝输出。

<figure>
<img src="/assets/projects/transparent-tray/height-offset-result.jpg" alt="整摞三边与高度差法在多层透明叠盘上的检测可视化，绿线为左右实测外沿，红线为整摞实测下边缘，橙线和黄点为推算出的顶层近侧边与四角，中心为顶层位姿坐标轴" loading="lazy" width="930" height="600" style="width:100%;max-width:930px;height:auto;display:block;margin-inline:auto">
<figcaption>三边高度差法可视化示意：左右绿线与整摞底部红线为实际观测边，橙色近侧边与 TL/TR/BL/BR 四个角点由物理尺寸和法向高度差推算，中心 C 为顶层位姿坐标系。</figcaption>
</figure>

## 从三条直线到顶层 6D 位姿

三边高度差法里最关键的一步，是把<strong>底层的红线</strong>和<strong>顶层的位姿</strong>通过三维几何严格联系起来（实现在 `geometry.py` 的 `recover_geometry()` 中）。它不是在图像上给红线加一个固定像素偏移，而是在相机三维空间里直接解平面与直线约束：

1. <strong>反投影平面定三维方向</strong>：把去畸变后的左、右、下三条齐次直线经相机内参 `K^T l` 变换，得到相机坐标系下三个反投影平面的单位法向量 `n_l`、`n_r`、`n_b`。左右两平面相交（`n_l × n_r`）直接给出两条平行侧边的三维方向 `x`；下边缘平面与侧边方向叉乘给出横边方向；两者再叉乘得到朝向相机的托盘平面法向 `n`。
2. <strong>引入宽度与法向高度差解近侧角点</strong>：假设左右两条线落在顶层平面的两条侧边上，而红线平行于顶层横边、且位于沿法向低 `height_offset_mm` 的下边缘参考平面上。把<strong>实测托盘宽度</strong>和<strong>实测法向高度差</strong>联立成一个 3×3 线性方程组（同时检查矩阵条件数，防止几何病态），直接解出顶层近侧左角点 `BL` 和右角点 `BR` 的三维坐标。
3. <strong>推算远侧角点并做 PnP</strong>：从 `BL / BR` 沿侧边三维方向延伸实测托盘长度，得到远侧角点 `TL / TR`，检查凸性与方向合理性后，将四个角点送入 `cv2.solvePnP(..., cv2.SOLVEPNP_ITERATIVE)` 求解最终的 `tray2cam`。
4. <strong>转到机器人基座系</strong>：在线或离线提供 `camera2base`，或用 `cam2head` 手眼外参叠加图像时间戳对应的 `HEAD → BASE` TF，算出 `tray2base = camera2base @ tray2cam`。

这套几何模型有一个对货架场景非常友好的特性：<strong>允许远侧两个角点（`TL / TR`）超出画面</strong>，只要推算出的三维矩形中心投影落在图像内即可（`validate_inferred_quad()`）。代价也很明确：`height_offset_mm` 是下边缘参考平面到目标顶层平面沿法线的真实物理距离（例如当前货架配置实测为 `68 mm`），不是像素偏移，也不能把层数当毫米；一旦换了托盘、增减了叠盘层数或改了底座支架，必须重新测量并更新这个参数。

## 离线对照与工程边界

在把三个入口都整理成可离线回放后，我在白色桌面单盘和货架叠盘两组离线测试数据上把三种方法放在一起跑了对照：

| 场景 | 基础四边法（`four_edge`） | 叠盘顶面三边法（`stack_head_old`） | 三边高度差法（`height_offset`） |
|---|---|---|---|
| 白色桌面单盘（1 帧） | 正常检出并输出位姿（`pose=1`） | 右边未通过独立验证，拒出（`right_edge_not_verified`） | 可输出推算位姿，但默认叠盘尺寸与高度差未针对该单盘实测 |
| 货架叠盘（3 个 case） | 检出外轮廓，但无法直接作为顶层位姿（`pose=0`） | 3 帧均因补全轮廓拟合失败拒出（`completed_contour_fit_failed`） | 3 帧均稳定解出顶层推算位姿（`height_offset_inferred`，`pose=True`） |

下面这张桌面四宫格对比图可以直观看出三种方法的差异——同一个透明托盘，不同假设下得到的线和拒出条件完全不同：

<figure>
<img src="/assets/projects/transparent-tray/methods-comparison.jpg" alt="同一帧透明托盘上三种边缘检测方法的四宫格对比：原图、基础四边法、叠盘顶面三边法和三边高度差法" loading="lazy" width="1240" height="928" style="width:100%;height:auto">
<figcaption>同帧三种方法可视化对比：左上为输入，右上为 four_edge（四边拟合成功并输出位姿），左下为 stack_head_old（几何校验未通过主动拒出），右下为 height_offset（按默认 68 mm 叠盘高度差推算，能直观看到参数与单盘物理尺寸不匹配时远侧角点会外伸）。</figcaption>
</figure>

这张图其实顺手把<strong>方法边界</strong>也画出来了。写完这套代码后，我在文档和输出字段里特意保留了几条“反自欺”的约束：

- <strong>推算边不是观测边</strong>：三边法和高度差法画出来的橙色近侧边、远侧角点都来自几何推算，不能当成图像里独立观测到的边缘。
- <strong>顶层身份是几何假设</strong>：只要没有额外的层数传感器或独立顶面确认，输出里的 `top_layer_confirmed` 就明确标为 `false`。
- <strong>重投影误差小不等于绝对精度高</strong>：PnP 重投影误差只反映推算角点与刚体模型是否自洽；如果托盘长宽填错，或者 `height_offset_mm` 没按当前层数实测更新，重投影误差依然可以很小，但算出的三维位置会系统性偏移（就像右下角桌面图里那样）。
- <strong>宁可拒出，不乱输出</strong>：强反光、遮挡、轮廓与货架严重粘连或全图回退出现得分接近的多解时，程序直接拒出并写明失败原因，交给上层重试或人工排查。

## 工程化收口：解耦、可离线与可追溯

早期的脚本把图像处理、ROS 订阅、画图、写文件全揉在一起，每次调一个阈值都要上真机开相机。整理成 `transparent_tray_edge_detect` 包之后，我把职责拆干净了：

- <strong>算法共用与独立边界</strong>：`edge_common.py` 放预处理、外轮廓提取和 RANSAC+Huber 直线拟合，`geometry.py` 放投影、交点、PnP 和高度差几何恢复；三种检测器各自的轮廓筛选、断连与回退留在 `four_edge.py`、`stack_head_old.py`、`vision.py` 和 `subject_search.py` 中。
- <strong>核心不绑死 ROS</strong>：绘图（`rendering.py`）、归档（`recording.py`）、文字诊断（`diagnostics.py`）和坐标变换（`transforms.py`）各自独立；离线验证只需要普通 Python + OpenCV + NumPy + PyYAML，在线部署时再通过 ROS Noetic 节点订阅头部相机图像与 `CameraInfo`，配合手眼外参和时间戳对齐的 TF 输出 `tray2base`。
- <strong>失败也要留痕</strong>：单帧示例和正式入口都会按日期归档 `input.png`、`result.png`、`result.json` 以及分步过程图（灰度、CLAHE、Canny、闭运算、主体轮廓、每条边的离群点剔除），哪怕检测失败也会保存已有步骤图——现场出了问题，直接翻过程图就能看出是阈值断边、货架粘连还是尺寸配错。

## 小结

把这三篇实践连起来看，三条路线各自卡住了不同的生态位：

- <strong>WAPR</strong>：有 CAD 模型、纹理或深度正常的不透明物体，推理极快；
- <strong>FoundationPose</strong>：泛化更强、能做无模型定位，适合低频首次定位加示教抓取；
- <strong>传统边缘检测 + 投影几何</strong>：专治透明、反光、难建模又难标注的规则工业件，不需要深度图，也不需要 GPU 和训练数据，靠的是稳定的边缘提取和诚实的物理尺寸约束。

真实机器人系统里很少有通吃一切的单一模型。当深度学习和三维扫描在透明材质上失效时，把问题退回到“画面里哪些边最稳、已知哪些物理先验”，往往比硬堆数据更快把系统跑稳。
