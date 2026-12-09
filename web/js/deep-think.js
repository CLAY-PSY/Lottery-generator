// 深度思考：从云端获取开奖历史和算好的结果 → 核对两边对得上 → 给出结果，三步在结果框里各逐字打出一句话，前两步下面有进度条，号码直接出现在中间的卡片上
// 训练和预测在 GitHub Actions 里云端完成（scripts/deep_think.py）：TensorFlow 神经网络，红球 LSTM + CRF，蓝球三层 LSTM 或 LSTM + CRF。
// 网页不做任何计算，只核对：云端结果是不是按最新一期算的、开奖号码对不对得上、号码个数和范围对不对：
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
async function generateDeep(){ // 深度思考：三步在下面的结果框里逐字打出（前两步带进度条），完成后号码直接出现在中间的卡片里
  if(isRolling) return // 正在生成就忽略
  const type=getType(),rule=DEEP_RULES[type] // 开始时的彩种和规则
  isRolling=true // 标记为生成中
  showPickGhosts(true) // 一注的位置：空球呼吸，表示正在想
  toggleButtons(true) // 禁用按钮和切换
  resultInner.setAttribute("aria-busy","true") // 告诉读屏软件内容正在变化，先不播报
  const quick=matchMedia("(prefers-reduced-motion: reduce)").matches // 减弱动态效果时文字整句出现、进度条直接走满，不停顿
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
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,quick?0:Math.max(0,ms))) // 停一下（减弱动态效果时不停）
  const line=(label,text)=>new Promise(resolve=>{ // 显示一步：开头是加粗的小标题，后面一句话一个字一个字打出来（每秒约 25 个字）
    const p=document.createElement("p") // 一段
    p.className="deep-p" // 样式
    const b=document.createElement("b") // 小标题
    b.className="deep-step" // 样式
    b.textContent=label // 例如“第一步｜获取数据”
    const body=document.createElement("span") // 这句话
    p.append(b,body) // 小标题和这句话
    log.appendChild(p) // 放进结果框
    if(quick){body.textContent=text;follow();resolve();return} // 减弱动态效果：整句出现
    const start=performance.now() // 开始打字的时间
    const step=now=>{ // 每一帧
      const shown=Math.min(text.length,Math.floor((now-start)/40)+1) // 每 40 毫秒多一个字
      body.textContent=text.slice(0,shown);follow() // 显示
      if(shown<text.length) requestAnimationFrame(step) // 没打完继续
      else setTimeout(resolve,160) // 打完停一下
    }
    requestAnimationFrame(step) // 开始
  })
  const bar=()=>{ // 在这一步下面加一条进度条，返回让它走动的方法
    const track=document.createElement("div") // 进度条的槽
    track.className="deep-bar" // 样式
    track.setAttribute("role","progressbar") // 告诉读屏软件这是进度条
    track.setAttribute("aria-valuemin","0") // 最小
    track.setAttribute("aria-valuemax","100") // 最大
    const fill=document.createElement("i") // 走过的部分
    track.appendChild(fill) // 放进槽里
    log.appendChild(track) // 放进结果框
    follow() // 滚到最新一行
    return {
      to(x,ms){fill.style.transitionDuration=quick?"0s":`${ms}ms`;fill.style.transform=`scaleX(${x})`;track.setAttribute("aria-valuenow",Math.round(x*100))}, // 用 ms 毫秒走到 x（0～1）
      fail(){track.classList.add("fail")}, // 核对没通过：进度条变灰
    }
  }
  const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))) // 等进度条先画出来再走（动画才会从 0 开始）
  const same=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((x,i)=>x===b[i]) // 两组号码完全一样
  const okNums=(v,[n,max])=>Array.isArray(v)&&v.length===n&&new Set(v).size===n&&v.every(y=>Number.isInteger(y)&&y>=1&&y<=max) // 个数、范围、没有重复
  let loaded=false // 数据读到没有
  try{ // 尝试
    const loading=Promise.all([loadHistory(type),loadJSON(`data/deep-${type}.json`)]) // 马上开始从云端获取开奖历史和算好的深度思考结果
    loading.catch(()=>{}) // 打字期间就失败的，等下面 await 时再处理
    await line("第一步｜获取数据","正在从云端获取最新训练数据") // 第一步
    const bar1=bar(),started=performance.now() // 进度条、开始的时间
    await frame();bar1.to(.9,2500) // 还没下载完时慢慢走到九成
    const [data,deep]=await loading // 等下载完
    loaded=true // 读到了
    await wait(600-(performance.now()-started)) // 至少走 0.6 秒，看得清
    bar1.to(1,250);await wait(300) // 下载完：走满
    if(!deep.latestDraw||!deep.red||!deep.blue) throw new Error("深度思考结果不完整") // 文件有问题
    const [issue,,red,blue]=data.draws[0],count=data.draws.length // 开奖历史里最新的一期、总期数
    let check="" // 核对没通过的原因（通过时为空）
    if(deep.latest!==issue||deep.count!==count) check=deep.latest>issue?"开奖历史不是最新的，请联网后再试" // 开奖历史是旧的（联网失败时用了上次读到的）
      :`第 ${issue} 期的结果云端还在计算，请过几分钟再试` // 开出新一期，云端还在算
    else if(!same(deep.latestDraw.red,red)||!same(deep.latestDraw.blue,blue)) check=`第 ${issue} 期开奖号码对不上，请过几分钟再试` // 期号对上了，开奖号码对不上
    await line("第二步｜核对数据",check||`云端结果是按第 ${issue} 期算的`) // 第二步：核对的结果
    const bar2=bar() // 进度条
    await frame();bar2.to(1,600);await wait(650) // 走满
    if(check){ // 核对没通过：不给出号码
      bar2.fail() // 进度条变灰
      title.textContent=check.includes("还在计算")?"云端还在计算":"核对没通过" // 标题
      showPickGhosts(false) // 恢复成空球
    }else{ // 核对通过
      const ok=deep.ok===true&&okNums(deep.red.pred,rule.red)&&okNums(deep.blue.pred,rule.blue) // 号码个数、范围、没有重复，云端的自我检查也通过
      await line("第三步｜给出结果",ok?"号码个数和范围正确，全部通过。":"有一项没通过，请再试一次。") // 第三步
      title.textContent=ok?"已深度思考":"核对没通过" // 标题
      if(ok) showPick({red:deep.red.pred,blue:deep.blue.pred}) // 号码直接出现在中间的卡片上（按模型输出的顺序）
      else showPickGhosts(false) // 没通过：不给出号码，恢复成空球
    }
    resultInner.classList.add("deep-done") // 完成（过程留在窗口里，可以上下滑动回看）
  }catch(error){ // 获取数据失败，或者数据文件有问题
    console.warn("深度思考失败:",error) // 在控制台记录
    showPickGhosts(false) // 一注的位置恢复成空球
    resultInner.innerHTML="" // 清空
    resultInner.className="result-inner" // 普通样式
    const p=document.createElement("div") // 提示
    p.className="deep-p" // 样式
    p.style.alignSelf="stretch" // 占满宽度
    p.textContent=loaded?"深度思考出错，请再试一次":"从云端获取数据失败，请联网后重试" // 提示内容
    resultInner.appendChild(p) // 显示
  }finally{ // 无论成败
    isRolling=false // 标记为生成结束
    resultInner.removeAttribute("aria-busy") // 读屏软件播报结果
    toggleButtons(false) // 恢复按钮和切换
  }
}
