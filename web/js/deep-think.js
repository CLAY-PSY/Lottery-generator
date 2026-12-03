// 深度思考：读取服务器上算好的结果（data/deep-ssq.json、deep-dlt.json），把思考过程逐段写出来，再给出一注
// 计算在 GitHub Actions 里离线完成（scripts/deep_think.py）：特征工程 → 逻辑回归和梯度提升树（LightGBM）→ 时间序列交叉验证 → 按验证成绩融合 → 预测下一期。
// 手机上不再训练模型：同一份开奖数据，所有设备看到的结果完全一样，打开就能看；开出新一期后，工作流把开奖数据和深度思考结果一起更新
const WEEKDAYS=["周日","周一","周二","周三","周四","周五","周六"] // 星期的写法（getUTCDay 的 0～6）
const jsonCache={} // 上次读到的文件：路径 → 内容（联网失败时用）
async function loadJSON(path){ // 读取一个数据文件：每次都向服务器确认最新版本，联网失败时用上次读到的
  try{ // 先联网取
    const response=await fetch(path,{cache:"no-cache"}) // 向服务器确认最新版本（没变时服务器只回“没变”，很快）
    if(!response.ok) throw new Error(`HTTP ${response.status}`) // 读取失败
    const data=await response.json() // 解析 JSON
    jsonCache[path]=data // 记下，联网失败时用
    return data // 返回
  }catch(error){ // 联网失败
    if(jsonCache[path]) return jsonCache[path] // 用上次读到的
    throw error // 一次都没读到过
  }
}
async function loadHistory(type){ // 读取开奖历史（data/ssq.json、data/dlt.json，每期：[期号, 日期, 红球, 蓝球]，新的在前）
  const data=await loadJSON(`data/${type}.json`) // 读取
  if(!Array.isArray(data.draws)||data.draws.length<200) throw new Error("数据不完整") // 期数太少说明文件有问题
  return data // 返回
}
try{localStorage.removeItem("deep-net-v3")}catch(error){} // 清掉旧版在浏览器里训练时存下的结果（现在由服务器统一计算，用不到了）
function pad2(n){ // 号码补零成两位（随机选号也用）
  return String(n).padStart(2,"0") // 例如 7 → 07
}
async function generateDeep(){ // 深度思考：思考过程在下面的结果卡片里一段段“写”出来，想完在中间的卡片里给出这一注
  if(isRolling) return // 正在生成就忽略
  const type=getType(),rule=DEEP_RULES[type] // 开始时的彩种和规则
  isRolling=true // 标记为生成中
  showPickGhosts(true) // 一注的位置：空球呼吸，表示正在想
  toggleButtons(true) // 禁用按钮和切换
  resultInner.setAttribute("aria-busy","true") // 告诉读屏软件内容正在变化，先不播报
  const quick=matchMedia("(prefers-reduced-motion: reduce)").matches // 减弱动态效果时文字整段出现
  resultInner.innerHTML="" // 清空结果
  resultInner.className="result-inner deep" // 深度思考样式
  resultInner.scrollTop=0 // 滚回顶部
  const head=document.createElement("div") // 标题行
  head.className="deep-head" // 样式
  head.innerHTML='<span class="deep-dot"></span><span class="deep-title">深度思考中</span><span class="deep-time"></span>' // 圆点、标题（不显示实时计时）
  const title=head.querySelector(".deep-title") // 标题
  const log=document.createElement("div") // 思考过程正文
  log.className="deep-log" // 样式
  log.id="deep-log" // 供标题行的 aria-controls 引用
  resultInner.append(head,log) // 放进结果区
  const {follow}=logScroller(log) // 有新内容时滚到最新一行（往上翻看时不拽回），并更新上下渐隐
  const write=(label,text)=>new Promise(resolve=>{ // 写一段：开头是加粗的小标题，正文一个字一个字出现（每秒约 120 个字）
    const p=document.createElement("p") // 一段
    p.className="deep-p" // 样式
    if(label){const b=document.createElement("b");b.className="deep-step";b.textContent=label;p.appendChild(b)} // 小标题
    const body=document.createElement("span") // 正文
    p.appendChild(body) // 放进段落
    log.appendChild(p) // 放进思考过程
    if(quick){body.textContent=text;follow();setTimeout(()=>resolve(body),120);return} // 减弱动态效果：整段出现
    let shown=0,last=performance.now() // 已显示的字数、上一帧时间
    const step=now=>{ // 每一帧
      shown=Math.min(text.length,shown+Math.max(1,Math.round((now-last)*.12))) // 按经过的时间多显示几个字
      last=now;body.textContent=text.slice(0,shown);follow() // 显示
      if(shown<text.length) requestAnimationFrame(step) // 没写完继续
      else setTimeout(()=>resolve(body),160) // 写完停一下
    }
    requestAnimationFrame(step) // 开始
  })
  const nums=v=>v.map(pad2).join(" ") // 号码列表的写法
  const fmt=x=>x.toLocaleString("en-US") // 千位逗号
  const pct=x=>`${(x*100).toFixed(1)}%` // 一位小数的百分比
  const sorted=v=>[...v].sort((a,b)=>a-b) // 从小到大
  const weights=w=>`逻辑回归 ${Math.round(w.lr*100)}%、梯度提升树 ${Math.round(w.gbm*100)}%、均匀基准 ${Math.round(w.base*100)}%` // 融合权重的写法
  const probs=b=>{const lo=Math.min(...b.prob),hi=Math.max(...b.prob);return b.pick.length===1?`开出概率 ${pct(hi)}`:hi-lo<.0005?`各号概率都在 ${pct(hi)} 左右，按模型分数取前 ${b.pick.length} 个`:`开出概率 ${pct(lo)}～${pct(hi)}`} // 选出号码的概率
  let loaded=false,stale=false // 读到没有、结果是不是还没跟上最新一期
  try{ // 尝试
    const [data,deep]=await Promise.all([loadHistory(type),loadJSON(`data/deep-${type}.json`)]) // 开奖历史、服务器算好的深度思考结果
    loaded=true // 读到了
    if(deep.latest!==data.draws[0][0]||deep.count!==data.draws.length){stale=true;throw new Error("深度思考结果还没跟上最新一期")} // 开奖数据已经更新、结果还在计算
    const R=deep.red,B=deep.blue,[kr]=rule.red // 红球、蓝球的结果，红球个数
    const reds=sorted(R.pick),blues=sorted(B.pick) // 选出的号码（从小到大显示）
    const next=new Date(deep.next+"T00:00:00Z") // 下一期预计的开奖日期
    await write("思路",`为${deep.name}选 1 注：把全部 ${fmt(deep.count)} 期开奖整理成“每一期 × 每个号码”的样本，用逻辑回归和梯度提升树两种模型算出每个号码下一期开出的概率；按时间顺序做交叉验证，按验证成绩给模型定权重，取概率最高的号。`)
    await write("数据",`共 ${fmt(deep.count)} 期（${deep.first} 至 ${deep.last}），最新第 ${deep.latest} 期：红 ${nums(deep.latestDraw.red)}，蓝 ${nums(deep.latestDraw.blue)}。下一期预计 ${next.getUTCMonth()+1} 月 ${next.getUTCDate()} 日（${WEEKDAYS[next.getUTCDay()]}）开奖。`)
    await write("第一步｜特征工程",`每个号码每期算 ${deep.features} 项特征：近 5～100 期和全部历史的出现率、当前遗漏、平均遗漏、欲出几率、指数平滑、上期是否开出、邻号、马尔可夫转移概率、和上期号码的关联、奇偶大小区间和同组热度，都只用当期之前的开奖；红球 ${fmt(R.rows)} 行、蓝球 ${fmt(B.rows)} 行样本。`)
    await write("第二步｜训练模型",`逻辑回归（L2 正则）和梯度提升树（LightGBM，每棵树不超过 4 层，红球 ${R.trees} 棵、蓝球 ${B.trees} 棵，树数由提前停止决定），都输出每个号码开出的概率。`)
    await write("第三步｜交叉验证",`最近 ${fmt(deep.folds*deep.foldSize)} 期按时间分 ${deep.folds} 折，每折只用之前的开奖训练、预测之后 ${deep.foldSize} 期。红球对数损失：逻辑回归 ${R.logloss.lr.toFixed(4)}、梯度提升树 ${R.logloss.gbm.toFixed(4)}、均匀基准 ${R.logloss.base.toFixed(4)}（越小越好）；取概率最高的 ${kr} 个，平均每期中 ${R.hits.blend.toFixed(2)} 个（理论 ${R.hits.theory.toFixed(2)} 个）。`)
    await write("第四步｜模型融合",`按验证的对数损失找最优权重。红球：${weights(R.weights)}；蓝球：${weights(B.weights)}。${R.top.length?`最有用的特征是「${R.top.slice(0,2).join("」「")}」。`:""}`)
    await write("第五步｜预测下一期",`用全部开奖重新训练，算出下一期每个号码的概率：红 ${nums(reds)}（${probs(R)}）；蓝 ${nums(blues)}（${probs(B)}）。`)
    const okNums=(v,[n,max])=>v.length===n&&new Set(v).size===n&&v.every(y=>Number.isInteger(y)&&y>=1&&y<=max) // 个数、范围、没有重复
    const ok=okNums(reds,rule.red)&&okNums(blues,rule.blue) // 自我检查
    await write("第六步｜自我检查",ok?"号码个数和范围正确，全部通过。":"有一项没通过，请再试一次。")
    title.textContent="已深度思考" // 标题改成已完成（不显示用时）
    resultInner.classList.add("deep-done") // 想完了（思考过程留在窗口里，可以上下滑动回看）
    showPick({red:reds,blue:blues}) // 中间的卡片填上这一注
  }catch(error){ // 读取失败、结果还没跟上最新一期，或者其他错误
    console.warn("深度思考失败:",error) // 在控制台记录
    showPickGhosts(false) // 一注的位置恢复成空球
    resultInner.innerHTML="" // 清空
    resultInner.className="result-inner" // 普通样式
    const p=document.createElement("div") // 提示
    p.className="deep-p" // 样式
    p.style.alignSelf="stretch" // 占满宽度
    p.textContent=stale?"最新一期的深度思考还在计算，请过几分钟再试":loaded?"深度思考出错，请再试一次":"读取开奖历史失败，请联网后重试" // 提示内容
    resultInner.appendChild(p) // 显示
  }finally{ // 无论成败
    isRolling=false // 标记为生成结束
    resultInner.removeAttribute("aria-busy") // 读屏软件播报结果
    toggleButtons(false) // 恢复按钮和切换
  }
}
