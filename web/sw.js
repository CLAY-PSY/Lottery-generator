// 离线缓存：从主屏幕打开时，没有网络也能用
// 页面、样式、脚本、开奖历史优先联网取最新版（有更新时自动用上），断网时才用缓存；图标、图片和清单优先用缓存
// 只缓存本站正常返回（200）的内容；只有首页才会存成离线用的首页（直接打开数据文件、图片等不会把它们当成首页存下）
const CACHE="lottery-v24" // 缓存名称：缓存的文件有变化时把版本号加 1，旧缓存会被清掉（v2 加入开奖历史，v3 加入开屏图片，v4 换新图标，v5 应用改名“幸运选号”，v8 样式和脚本拆成单独的文件，v9 加入深度思考结果，v10 深度思考改用神经网络，v11 思考过程改由云端写好，v12 改成获取数据、核对数据、给出结果，逐字打出，带进度条，v13 加强安全，v14 深度思考的进度条改成真实进度，v15 深度思考的文字改成淡入，v16 去掉进度条，深度思考和随机选号都是五步逐字打出、一步一行，v17 改随机选号五步和深度思考第五步的说法，v18 随机选号五步的小标题都改成四个字、改第二步的说法，v19 深度思考第二步改成“云端结果按第几期算”，大乐透随机选号第四步改说法，v20 大乐透随机选号第四步加一个空格，v21 全面检查后修正：页面跳转交给浏览器、等缓存存完，读屏标签，v22 标题、小标题、出错提示也逐字打出，v23 再次检查后去掉被覆盖、不起作用的样式，改正过时的注释，v24 横屏屏幕太矮时过程窗口变矮（标题和卡片不再被切掉）、窄横屏按钮的字不折行、转屏后过程重新调字号、字符编码声明移到文件开头；v6、v7 用过，跳过）
const FILES=[ // 安装时预先缓存的文件
  "./", // 首页
  "./index.html", // 页面本身
  "./css/base.css", // 样式
  "./css/layout.css", // 样式
  "./css/glass.css", // 样式
  "./css/controls.css", // 样式
  "./css/process.css", // 样式
  "./css/buttons.css", // 样式
  "./css/balls.css", // 样式
  "./css/landscape.css", // 样式
  "./css/save-dialog.css", // 样式
  "./css/splash.css", // 样式
  "./js/ios-app.js", // 脚本
  "./js/splash.js", // 脚本
  "./js/gestures.js", // 脚本
  "./js/common.js", // 脚本
  "./js/pick-card.js", // 脚本
  "./js/random-pick.js", // 脚本
  "./js/deep-think.js", // 脚本
  "./js/save-image.js", // 脚本
  "./js/liquid-glass.js", // 脚本
  "./js/main.js", // 脚本
  "./manifest.webmanifest", // 网页应用清单
  "./icons/apple-touch-icon.png?v=2", // 主屏幕图标（地址和页面里引用的一致，带版本号）
  "./icons/icon-192.png?v=2", // 192 图标
  "./icons/icon-512.png?v=2", // 512 图标
  "./icons/icon-maskable-512.png?v=2", // 安卓自适应图标
  "./icons/favicon-32.png?v=2", // 标签页图标
  "./images/splash.jpg", // 开屏图片
  "./data/ssq.json", // 双色球开奖历史（深度思考用）
  "./data/dlt.json", // 大乐透开奖历史
  "./data/deep-ssq.json", // 双色球深度思考结果（服务器算好）
  "./data/deep-dlt.json" // 大乐透深度思考结果
]
const cacheable=response=>response.ok&&response.type==="basic" // 能不能存进缓存：本站正常返回的内容（不存出错页、跳转和别的网站的内容）
function keep(event,key,response){ // 把联网取到的新版本存进缓存，不挡住页面；让浏览器等存完再停掉离线缓存（不然可能存到一半被停掉，断网时用的还是旧版）
  const saving=caches.open(CACHE).then(cache=>cache.put(key,response)).catch(()=>{}) // 存不进去（例如空间不够）不影响页面
  try{event.waitUntil(saving)}catch(error){} // 个别浏览器这时不让再等：照样存，只是可能被提前停掉
}
self.addEventListener("install",event=>{ // 安装时
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(FILES.map(url=>new Request(url,{cache:"reload"})))).then(()=>self.skipWaiting())) // 绕过浏览器缓存取最新的全部文件存起来（不会存进刚发布前的旧版），然后立即启用新版本
})
self.addEventListener("activate",event=>{ // 启用时
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())) // 删掉旧版本的缓存，并立即接管已打开的页面
})
self.addEventListener("fetch",event=>{ // 页面发出请求时
  const request=event.request // 这个请求
  const url=new URL(request.url) // 请求的网址
  if(request.method!=="GET"||url.origin!==location.origin) return // 只处理本站的 GET 请求
  const path=url.pathname // 请求的路径
  if(request.mode==="navigate"){ // 打开页面
    const last=path.slice(path.lastIndexOf("/")+1) // 路径最后一段
    const home=!last.includes(".")||last==="index.html" // 打开的是首页（/、/index.html、少了结尾斜杠的网址）；直接打开数据文件、图片时不是
    // 带 no-cache 向服务器确认是否有新版：GitHub Pages 的页面在浏览器缓存里能存 10 分钟，不加的话刚发布的修改要过一会儿才生效。
    // 服务器要求跳转时（例如以后网站换了网址）交给浏览器自己跳（redirect: manual）：把跟着跳转取到的页面直接交回去，浏览器会当作出错，页面打不开
    event.respondWith(fetch(request.url,{cache:"no-cache",credentials:"same-origin",redirect:"manual"}).then(response=>{ // 先联网取最新版
      if(home&&cacheable(response)) keep(event,"./index.html",response.clone()) // 首页取到了：更新缓存里的页面（跳转不存）
      return response // 返回联网取到的页面（跳转时浏览器接着跳）
    }).catch(()=>home?caches.match("./index.html"):caches.match(request,{ignoreSearch:true}))) // 断网时：首页用缓存里的页面，其他文件用缓存里的同一个文件
    return // 结束
  }
  if(path.includes("/data/")||/\.(css|js)$/.test(path)){ // 开奖历史（每天会更新）、样式和脚本（改代码后要马上用上）
    event.respondWith(fetch(request.url,{cache:"no-cache",credentials:"same-origin"}).then(response=>{ // 先联网取最新的
      if(cacheable(response)) keep(event,request,response.clone()) // 取到了：更新缓存
      return response // 返回联网取到的
    }).catch(()=>caches.match(request,{ignoreSearch:true}))) // 断网时用缓存
    return // 结束
  }
  event.respondWith(caches.match(request).then(hit=>hit||fetch(request))) // 其他文件（图标、图片、清单）：缓存里有就用缓存，没有再联网
})
