// 个人版专用。发布候选包从独立目录读取通用文案。
(() => {
  const GREETINGS = Object.freeze({
    ai: { label: 'AI 工作流', body: '您好，熟练搭建Claude CLI+DeepSeek V4 Pro API开发工作流，借助Codex标准化提示词，梳理业务需求生成高利用率Prompt，优化Token消耗、降低调用成本；掌握MCP、AI Skill开发，开源AI工具实践沉淀至GitHub，梳理完整工作流迭代文档，持续跟进大模型技术动态，精通大模型基础原理与工程落地流程。',
      short: '您好，我用 Claude CLI、DeepSeek V4 Pro API 和 Codex 搭建开发工作流，做过 MCP、AI Skill 和提示词优化。' },
    qt: { label: 'C++ / Qt / OCCT', body: '您好，我的第一段实习从事c++ Qt+OCCT工业切割三维工具开发。第一阶段熟悉几何库，练习实体、线框基础几何操作；第二阶段进行业务功能开发，完成STEP模型导入、孔与轮廓提取、切割路径、曲线等分、法线可视化，处理多孔倒角异形模型边界，开发管材法线、割缝补偿，用路径偏移补偿激光切割误差；第三阶段自研封装层，借助AI辅助逆向研读OCCT源码，校验底层几何逻辑，优化算法与Qt三维视图交互。',
      short: '您好，我用 C++、Qt 和 OCCT 开发过工业切割三维工具，负责 STEP 导入、轮廓提取、切割路径和割缝补偿。' },
    cad: { label: 'C# / AutoCAD', body: '您好，我的第二段实习参与连锁餐饮AutoCAD施工图插件C# 开发。落地工作流：真实DWG预演→规则确认→Codex实现→工程接入→宿主复验。基于DWG与手绘稿提炼几何规则，由Codex生成修改代码后接入工程；复验阶段做样本校验：墙体外尺手绘5条总尺测点全部吻合；双层目录核验38项双层、36项单层图纸编号回写；道具索引画法55种扩至70种，按层高切换灯带，完成24处道具核验。流程拦截回归问题，缩减人工核对，提升迭代验收效率，三项功能全部交付。',
      short: '您好，我用 C# 开发过连锁餐饮 AutoCAD 施工图插件，在真实 DWG 中完成了墙体标注、图纸编号回写和道具索引核验。' },
  });
  const CLOSING = "具体实习经历也有这方面的，可以同意后发您。\n并且这边两个实习的项目我都制作成了演示视频，进一步沟通后可以发您";
  const edition={GREETINGS,CLOSING,shortClosing:' 两段实习均有演示视频，方便的话可以发您。'};
  globalThis.ApplyEdition=edition;
  if(typeof module!=='undefined' && module.exports) module.exports=edition;
})();
