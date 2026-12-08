// 深度思考：读取云端算好的结果（data/deep-ssq.json、deep-dlt.json），把思考过程逐段写出来，再给出一注
// 全部在 GitHub Actions 里云端完成（scripts/deep_think.py）：用 TensorFlow 训练神经网络（红球 LSTM + CRF，蓝球三层 LSTM 或 LSTM + CRF），
// 预测下一期，写好六步思考过程，做自我检查。网页不做任何计算，只把云端写好的思考过程和号码照原样显示出来：
// 同一份开奖数据，所有设备看到的完全一样；开出新一期后，工作流把开奖数据和深度思考结果一起更新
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
try{localStorage.removeItem("deep-net-v3")}catch(error){} // 清掉旧版在浏览器里训练时存下的结果（现在由云端统一计算，用不到了）
function pad2(n){ // 号码补零成两位（随机选号也用）
  return String(n).padStart(2,"0") // 例如 7 → 07
}
async function generateDeep(){ // 深度思考：思考过程在下面的结果卡片里一段段“写”出来，想完在中间的卡片里给出这一注
  if(isRolling) return // 正在生成就忽略
  const type=getType() // 开始时的彩种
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
  let loaded=false,stale=false // 读到没有、结果是不是还没跟上最新一期
  try{ // 尝试
    const [data,deep]=await Promise.all([loadHistory(type),loadJSON(`data/deep-${type}.json`)]) // 开奖历史、云端算好的深度思考结果
    loaded=true // 读到了
    if(deep.latest!==data.draws[0][0]||deep.count!==data.draws.length){stale=true;throw new Error("深度思考结果还没跟上最新一期")} // 开奖数据已经更新、结果还在计算
    if(!Array.isArray(deep.steps)||!deep.steps.length) throw new Error("深度思考结果不完整") // 文件有问题
    for(const [label,text] of deep.steps) await write(label,text) // 逐段写出云端写好的思考过程
    title.textContent=deep.ok?"已深度思考":"自我检查没通过" // 标题改成已完成（不显示用时）
    resultInner.classList.add("deep-done") // 想完了（思考过程留在窗口里，可以上下滑动回看）
    if(deep.ok) showPick({red:deep.red.pred,blue:deep.blue.pred}) // 中间的卡片填上这一注（按模型输出的顺序）
    else showPickGhosts(false) // 云端自我检查没通过：不给出号码，恢复成空球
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
