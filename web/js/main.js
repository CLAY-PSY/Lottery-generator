// 启动：绑定两个按钮，一注卡片先放空球；自动换上新版时，把选好的彩种、方式和已经选出的号码原样放回来
document.getElementById("generate-btn").onclick=()=>getMode()==="deep"?generateDeep():generateRandom() // 点击“生成号码”：按选号方式生成
document.getElementById("save-btn").onclick=saveAsImage // 点击“保存图片”时保存
showPickGhosts(false) // 打开页面时一注卡片先放空球
addEventListener("pageshow",()=>{ // 页面显示出来时：从别的页面后退回来，浏览器会恢复上次选的彩种，但比上面那行晚，空球的个数会对不上
  if(!isRolling&&pickLine.querySelector(".ghost")) showPickGhosts(false) // 还是空球就按现在选中的彩种重新放
})
// 用着的时候换上新版要重新打开页面（见 open.js）：先记下现在的样子，重新打开后马上放回去
function keepState(){ // 记下选好的彩种、方式，已经选出的一注和它的过程
  const lines=[...resultInner.querySelectorAll(".deep-log .deep-p")] // 过程的每一行
  const title=resultInner.querySelector(".deep-title") // 过程的标题
  sessionStorage.setItem("kept",JSON.stringify({ // 存成文字（只在这个页面里有效，关掉就没有了）
    type:getType(),mode:getMode(), // 彩种、选号方式
    red:[...pickLine.querySelectorAll(".red:not(.ghost)")].map(ball=>+ball.textContent), // 红球
    blue:[...pickLine.querySelectorAll(".blue:not(.ghost)")].map(ball=>+ball.textContent), // 蓝球
    title:title?title.textContent:"", // 标题，例如“已随机选号”
    lines:lines.map(p=>[...p.children].map(part=>part.textContent)) // 每一行：小标题、正文
  }))
}
function restoreState(){ // 放回去；没有记下的，或者对不上时，就是刚打开的样子
  let kept=null // 记下的样子
  try{ // 尝试
    kept=JSON.parse(sessionStorage.getItem("kept")) // 读出来
    sessionStorage.removeItem("kept") // 只用一次
  }catch(error){} // 浏览器不让存东西
  if(!kept) return // 没有：平常打开
  try{ // 尝试
    document.getElementById(`type-${kept.type}`).checked=true // 彩种
    document.getElementById(`mode-${kept.mode}`).checked=true // 选号方式
    showPickGhosts(false) // 空球的个数按彩种
    if(kept.red.length) showPick(kept) // 已经选出的一注
    pickLine.querySelectorAll(".reveal").forEach(ball=>ball.classList.remove("reveal")) // 直接显示，不再一个个弹出来
    if(!kept.lines.length) return // 没有过程
    const {title,log}=processWindow() // 过程窗口
    title.textContent=kept.title // 标题
    kept.lines.forEach(parts=>addLine(log).forEach((el,i)=>{el.textContent=parts[i]})) // 每一行
    fitSteps(log,kept.lines) // 按最长的一行定字号
    logScroller(log).follow() // 能上下滑，停在最新一行
    resultInner.classList.add("deep-done") // 已经完成
  }catch(error){console.warn("放回原来的号码失败:",error)} // 出错时就是刚打开的样子
}
restoreState() // 刚换上新版时放回去
