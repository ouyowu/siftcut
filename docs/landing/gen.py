# Builds site/index.html and site/zh-tw/index.html plus /assets/cut from this folder.  usage: gen.py <site dir>
#
# This is the maintainer's script. It needs the two example cuts' data and pictures (jp/data.json, data.json and the
# stills, which are not in the repository) and the underwater cut plan in a test folder on the maintainer's machine
# (the path further down). The pages it writes are in site/: nobody else needs to run it. To change the page's
# words, edit template.html and the pairs of the Chinese page below.
import json,os,re,shutil,sys
import opencc
A=os.path.dirname(os.path.abspath(__file__))+'/'; OUT=sys.argv[1].rstrip('/')+'/'
tw=opencc.OpenCC('s2twp').convert
t=open(A+'template.html').read()
jp=json.load(open(A+'jp/data.json')); sea=json.load(open(A+'data.json'))
def must(s,a,b):
    assert a in s,'missing: '+a[:60]; return s.replace(a,b)
# ---------- shared: asset paths, head ----------
for a,b in (("dir:'jp/'","dir:'/assets/cut/jp/'"),("dir:''","dir:'/assets/cut/sea/'"),('src="jp/v/','src="/assets/cut/jp/v/'),('src="left/','src="/assets/cut/left/')): t=must(t,a,b)
LD={"@context":"https://schema.org","@type":"SoftwareApplication","name":"SiftCut","applicationCategory":"MultimediaApplication","operatingSystem":"macOS, Linux","license":"https://www.gnu.org/licenses/agpl-3.0.html","isAccessibleForFree":True,"offers":{"@type":"Offer","price":"0","priceCurrency":"USD"},"url":"https://www.siftcut.app/","codeRepository":"https://github.com/ouyowu/siftcut","description":"Open-source command-line tool that turns a folder of video clips into an editable rough-cut timeline for DaVinci Resolve and Final Cut Pro, and keeps a rejects timeline with the reason for every clip left out."}
def head(lang,title,desc,path,og):
    u='https://www.siftcut.app'
    return f'''<link rel="canonical" href="{u}{path}">
<link rel="alternate" hreflang="en" href="{u}/">
<link rel="alternate" hreflang="zh-Hant-TW" href="{u}/zh-tw/">
<link rel="alternate" hreflang="x-default" href="{u}/">
<meta property="og:type" content="website">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:url" content="{u}{path}">
<meta property="og:image" content="{u}/assets/{og}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#101010">
<link rel="preload" href="/assets/fonts/{'anton' if lang=='en' else 'noto-tc-black'}.woff2" as="font" type="font/woff2" crossorigin>
<script type="application/ld+json">{json.dumps(LD,ensure_ascii=False)}</script>
<style>'''
def page(s,data,lang,path,og,other_href,other_label,other_lang):
    title=re.search('<title>(.*?)</title>',s).group(1); desc=re.search('name="description" content="(.*?)"',s).group(1)
    s=s.replace('<style>',head(lang,title,desc,path,og),1)
    s=must(s,'<a href="#tested">'+('Tested on' if lang=='en' else '實測紀錄')+'</a></nav>','<a href="#tested">'+('Tested on' if lang=='en' else '實測紀錄')+f'</a><a href="{other_href}" hreflang="{other_lang}" lang="{other_lang}">{other_label}</a></nav>')
    s=must(s,'nav a:not(:last-child){display:none}','nav a:not(:last-child){display:none}nav{gap:0}')
    return s.replace('/*DATA*/',json.dumps(data,ensure_ascii=False,separators=(',',':')))
en=page(t,{'jp':jp,'sea':sea},'en','/','og-en.jpg','/zh-tw/','中文','zh-Hant-TW')
# ---------- zh-tw ----------
z=t
TAG={'food':'食物','close':'特寫','medium':'中景','wide':'遠景','crowd':'人群','cafe':'店內','talking':'有人說話','buildings':'建築','performance':'表演','dancing':'跳舞','landscape':'風景','temple':'寺廟','animals':'動物'}
def jpzh(r):
    r=r.rstrip('.'); o='';
    if r.startswith('Opens a moment of the shoot: '): o='新的一段開場：'; r=r[len('Opens a moment of the shoot: '):]
    a,q=r.split('; quality '); return o+'、'.join(TAG[x] for x in a.split(', '))+'；畫質分數 '+q
jz=json.loads(json.dumps(jp))
for s in jz['s']: s[5]=jpzh(s[5]) if s[5] else ''
plan=json.load(open(os.path.expanduser('~/Movies/siftcut-tests/home/projects/underwater-c2a6fbe4/cut_plan.json')))
sz=json.loads(json.dumps(sea))
strip=lambda r:re.sub(r'\s*(Slow (pull out|push in)\.|Dissolves in\.|Hard cut\.)','',r).strip()
def fix(x):
    # OpenCC turns 游 (to swim) into 遊 and keeps mainland 酒店; the colons were half-width.
    x=re.sub(r'遊(?![客戲覽樂])','游',x).replace('旅游','旅遊').replace('酒店','飯店').replace(':','：')
    return x
assert len(plan['segments'])==len(sz['s'])
for s,p in zip(sz['s'],plan['segments']):
    s[4]='開場' if s[4]=='Opening' else fix(tw(p.get('section') or '開場')); s[5]=fix(tw(strip(p['reason']))) if s[5] else ''
DROP={'Camera on its side, the whole clip is unusable':'相機側倒了，整段不能用','Upside down or sideways, the whole clip is unusable':'上下顛倒或整個拍歪，整段不能用','The camera never stops swinging':'鏡頭晃個不停','Only rubble, and dark':'只有碎石，畫面又暗','Usable, not chosen for this cut':'畫面可用，只是這版粗剪沒排進去','':''}
for c in sz['c']: c[4]=DROP[c[4]]
Z=[('<html lang="en">','<html lang="zh-Hant-TW">'),
('<title>SiftCut: a rough cut from hundreds of clips, on your own computer</title>','<title>SiftCut：幾百支素材整理成粗剪，全程在你自己的電腦上</title>'),
('content="SiftCut turns a folder of travel footage into an editable timeline for DaVinci Resolve or Final Cut Pro, with a written reason for every shot. Free, open source, runs on your computer."','content="SiftCut 把一整個旅行素材資料夾整理成 DaVinci Resolve 或 Final Cut Pro 可繼續剪的時間軸，每個鏡頭都寫明入選理由。免費、開源，在你自己的電腦上執行。"'),
('>What it leaves out</a>','>沒選上的鏡頭</a>'),('>What you get</a>','>輸出檔案</a>'),('>Tested on</a>','>實測紀錄</a>'),('<a href="#install">Install</a>','<a href="#install">安裝方式</a>'),
('<h1><span class="o">Hundreds of clips in.</span> <span class="hl">A&nbsp;rough cut</span> <span class="s">you can keep editing.</span></h1>','<h1><span class="o">幾百支素材，</span><span class="s"><i>整理成一條</i><i>能繼續剪的</i></span><span class="hl">粗剪時間軸。</span></h1>'),
('<span class="tag" aria-hidden="true">Free</span><span class="tag" aria-hidden="true">Open source</span>','<span class="tag" aria-hidden="true">免費</span><span class="tag" aria-hidden="true">開源</span>'),('<span>Rough cut</span>','<span>粗剪</span>'),('<span>Timeline</span>','<span>時間軸</span>'),('<span>Local</span>','<span>本機</span>'),('<span>Open source</span>','<span>開源</span>'),
('alt="A deer resting on the ground in Nara Park"','alt="奈良公園裡趴在地上休息的鹿"'),('<a href="/guides/talking-head-rough-cut/">Talking-head rough cut</a>',''),
('For travel and everyday vlogs. Point SiftCut at your footage folder. It picks the shots and cuts them to your song, or cuts a talking video line by line, builds the timeline for DaVinci Resolve or Final Cut Pro, and writes down why each shot is there.','給拍旅行和日常 vlog 的人用。把素材資料夾交給 SiftCut，它會挑出鏡頭、跟著你的歌剪，或是把對著鏡頭說話的影片一句一句剪好，排成 DaVinci Resolve 或 Final Cut Pro 的時間軸，並寫下每個鏡頭入選的理由。'),
('>Install on a Mac</a><small>Free and open source (<a href="https://github.com/ouyowu/siftcut">GitHub</a>). Runs from a terminal; there is no app. Linux partly tested, Windows not tried</small>','>在 Mac 上安裝</a><small>免費、開源（<a href="https://github.com/ouyowu/siftcut">GitHub</a>）。在終端機裡執行，沒有桌面 App。Linux 只測過一部分，Windows 沒試過</small>'),
('Dimmed clips were left out of the cut. Pick one to see why.','變暗的素材這次沒選進來，點一下就能看原因。'),
('aria-label="Example cuts"','aria-label="示範粗剪"'),('>Japan, 60 seconds to a song</button>','>日本，配一首歌剪成 60 秒</button>'),('>Underwater, 8 minutes</button>','>水下，8 分鐘</button>'),
('alt="A golden shop sign on a Dotonbori street at dusk"','alt="傍晚道頓堀街上的金色招牌"'),('<p>Person in frame, hidden on this page</p>','<p>畫面有人入鏡，本頁不顯示</p>'),
('aria-label="Play the cut"','aria-label="播放粗剪"'),('<p id="reason">Cafe, wide</p>','<p id="reason"></p>'),
('aria-label="Playhead. Left and right arrows move one shot."','aria-label="播放磁頭。按左右方向鍵切換上一個或下一個鏡頭。"'),
('<p class="cap">Two real cuts: 50 clips from Japan cut to a song in 24 shots, and 63 underwater clips cut to 50 shots with a written reason for each.</p>','<p class="cap">兩條真的剪出來的粗剪：日本 50 支素材配一首歌剪成 24 個鏡頭；水下 63 支素材剪成 50 個鏡頭，每個都寫了入選理由。</p>'),
('<h2>It tells you what it left out, and why.</h2>','<h2>沒選上的畫面，<wbr>它也會<wbr>告訴你原因。</h2>'),('From the underwater shoot: three of the clips that never made the cut.','水下那次拍攝裡，三支沒進粗剪的素材。'),
('alt="A sea horizon standing vertically because the camera was on its side"','alt="相機側倒了，海平面整條變成直的"'),('<figcaption>Camera on its side, the whole clip is unusable<','<figcaption>相機側倒了，整段不能用<'),
('alt="A tilted, pink-tinted view of the water\'s surface"','alt="傾斜且偏粉紅色的水面畫面"'),('<figcaption>Upside down or sideways, the whole clip is unusable<','<figcaption>上下顛倒或整個拍歪，整段不能用<'),
('alt="A single striped fish in blurred blue water"','alt="模糊藍水中游過的一條條紋魚"'),('<figcaption>The camera never stops swinging<','<figcaption>鏡頭晃個不停<'),
('Everything that stayed out sits on its own timeline, <code>rejects.fcpxml</code>, in shooting order, each piece with its reason as a marker. If the cut missed something, copy it into your timeline. Your originals are never moved, changed or re-encoded.','所有沒選進來的片段，都照拍攝順序排在另一條時間軸 <code>rejects.fcpxml</code> 上，每一段都有標記寫明原因。覺得漏了哪個鏡頭，從這裡複製回你的時間軸就好。原始檔不會被搬動、修改或重新編碼。'),
('<h2>You get a timeline, not a finished video.</h2><p>Every clip links to your original file. Trim it, reorder it, grade it, throw half of it away. SiftCut does the first pass and stops there.</p>','<h2>交給你的是<wbr>一條時間軸，<wbr>不是封死的<wbr>成品。</h2><p>時間軸上每一段都連回你的原始檔。要修進出點、調順序、調色，還是直接砍掉一半都隨你。SiftCut 只做第一輪，做到這裡為止。</p>'),
('<span>DaVinci Resolve and Final Cut Pro. On a Mac, Resolve imports it with one click from its Scripts menu</span>','<span>給 DaVinci Resolve 與 Final Cut Pro。在 Mac 上，從 Resolve 的 Scripts 選單點一下就能匯入</span>'),('<span>Premiere Pro. Not opened in Premiere itself yet</span>','<span>給 Premiere Pro。還沒在 Premiere 裡實際開過</span>'),('<span>Anything that reads OpenTimelineIO</span>','<span>任何支援 OpenTimelineIO 的剪輯工具</span>'),('<span>The reasons as coloured markers for Resolve, which reads none from the FCPXML. The one-click import on a Mac brings them in for you</span>','<span>選片理由的彩色標記，給 Resolve 用（它不讀 FCPXML 裡的標記）。在 Mac 上用一鍵匯入時會自動帶進去</span>'),('<span>Everything left out, with the reason</span>','<span>所有沒選上的素材，每段都附原因</span>'),('<span>A low-quality preview, to watch the cut before you open your editor</span>','<span>低畫質預覽片，還沒開剪輯軟體就能先看一遍</span>'),('<span>Every choice in writing, and the cuts to listen to first</span>','<span>每個取捨都寫成文字，並標出建議先聽一遍的剪接點</span>'),
('alt="Neon signs along the Dotonbori canal in Osaka under a deep blue evening sky"','alt="傍晚深藍色天空下，大阪道頓堀河岸的霓虹招牌"'),('<h2>Your footage stays on your computer.</h2>','<h2>素材就留在<wbr>你自己的<wbr>電腦裡。</h2>'),
('Transcribing speech, tagging shots, finding the subject and mapping the beat all run locally. The models download once, from huggingface.co (the voice detector from GitHub), about 250 MB for a montage. After that SiftCut works offline. There is no account.','把說話內容轉成逐字稿、幫鏡頭打標籤、找畫面主體、抓音樂節拍，全都在本機執行。模型只需下載一次，來源是 huggingface.co（人聲偵測模型來自 GitHub），配樂混剪大約 250 MB。下載完之後不連網也能用。不需要註冊帳號。'),
('If you let your own AI client direct the cut, it reads transcripts and contact sheets (small grids of stills), so those go to the AI service you chose. Your original files do not; a client that can watch video may also open the small review copies. Cut without an AI client and nothing is sent at all.','如果你讓自己的 AI 用戶端來當導演，它會讀逐字稿與縮圖表（小張靜態畫面排成的格子），這些會送到你所選的 AI 服務。原始檔不會送出；能看影片的 AI 用戶端還可能打開小尺寸的預覽副本。不接 AI 用戶端、只用 SiftCut 自己剪的話，不會送出任何資料。'),
('<h2>What has been tried, and what hasn’t.</h2><p>SiftCut is early. These are the maintainer’s own shoots.</p>','<h2>哪些測過了，哪些還沒。</h2><p>SiftCut 還在早期階段，底下都是作者拿自己拍的素材實測的結果。</p>'),
('A 200-clip Japan trip, 84 minutes and 45 GB, came in with cuts, dissolves and song in place. 38 of 38 markers, and 164 of 164 on the rejects. Two 10-minute talking episodes of the same trip came in with clips, B-roll, titles and fades. On a Mac, one click imports the timeline with its markers (tried in the free 21.2.1).','一趟日本行的 200 支素材、84 分鐘、45 GB，匯進去後剪輯點、疊化與配樂都對得上；主時間軸 38/38 個標記，rejects 時間軸 164/164 個標記都對上。同一趟旅行的兩集 10 分鐘說話影片也匯進去了，片段、B-roll、字卡和淡入淡出都在。在 Mac 上點一下就能把時間軸連同標記匯入（在免費版 21.2.1 試過）。'),
('<th>Speed</th><td>50 4K clips (7.25 GB, 16.5 minutes) from scan to export in 5 min 42 s on an Apple M5 Pro. Scanning has got faster since (six 4K clips: from 54 s to 15 s); the whole run was not timed again, and no other machine has been timed.</td>','<th>速度</th><td>50 支 4K 素材（7.25 GB、總長 16.5 分鐘），在 Apple M5 Pro 上從掃描到匯出 5 分 42 秒。之後掃描變快了（六支 4K 素材從 54 秒降到 15 秒），但整趟沒有重新計時，也還沒在其他機型上計時。</td>'),
('A 3-minute montage and a 10-minute talking cut came in with no warning seen; clips, dissolves, markers and keyframes match. A 60-second montage was taken from import to export. HDR clips from an iPhone (HLG) look right. Log colours not checked.','一條 3 分鐘的混剪和一條 10 分鐘的說話影片匯進去，沒看到警告；片段、疊化、標記與關鍵影格都對得上。一條 60 秒的混剪從匯入一路做到輸出。iPhone 拍的 HDR（HLG）片段顏色正常。Log 的顏色還沒檢查。'),('Not tried yet. If you do, tell us how it went.','還沒測過。如果你試了，歡迎回報結果。'),
('<th>Beta and experimental</th><td>Shot tags and search are Beta: on 50 frames sampled from the Japan trip, the top tag fitted 35. Ranking the takes of a repeated line, sorting a trip into episodes and the variety-show style are experimental.</td>','<th>Beta 與實驗性功能</th><td>鏡頭標籤和搜尋還是 Beta：從日本行抽 50 張畫面，排第一的標籤有 35 張是對的。同一句話說了幾遍時的排名、把一趟旅行分成幾集、綜藝風格的剪法，都還是實驗性功能。</td>'),
('<th>Systems and speech</th><td>macOS is the main platform. On Linux the tests pass, but speech, the real tagging model and a whole cut of real footage have not been run there. Windows has not been tried. Speech: English and Mandarin.</td>','<th>系統與語言</th><td>主要在 macOS 上開發和使用。Linux 上測試都通過，但語音轉文字、真正的標籤模型、用真實素材完整剪一條，都還沒在 Linux 上跑過。Windows 沒試過。說話內容支援英文和中文。</td>'),
('<th>The two cuts on this page</th><td>Exported, not yet opened in an editor or watched from start to end.</td>','<th>這一頁上的兩條粗剪</th><td>已經匯出，但還沒在剪輯軟體裡打開過，也還沒從頭看到尾。</td>'),
('<h2>Three lines to install, one to cut.</h2><p>There is no Mac app: you paste three lines into Terminal. The first needs <a href="https://brew.sh">Homebrew</a>, and whisper-cpp is only for speech. Never used Terminal? <a href="https://github.com/ouyowu/siftcut/blob/main/docs/getting-started.md#1-install-once">Getting started</a> takes it from opening the window. The package has been tried only on macOS. To run it from source instead, see the <a href="https://github.com/ouyowu/siftcut#install">README</a>.</p><p>When <code>siftcut doctor</code> lists each tool as <code>ok</code>, run the fourth line with your own folder and song: dragging one from Finder into the Terminal window types its path. The first run downloads about 250 MB of models, once, and shows how far each one is. For a talking video, leave the song out: <code>siftcut go ~/Footage/trip</code> (add <code>-l zh</code> when the speech is Mandarin). At the end it lists the files. With no work folder set they are in <code>.siftcut/export/</code> inside your footage folder, which Finder hides until you press ⌘ + Shift + . (full stop). Watch <code>preview.mp4</code> first, then open the timeline: in Resolve on a Mac, Workspace → Scripts → SiftCut import; in Final Cut Pro, File → Import → XML.</p>','<h2>三行安裝，一行開剪。</h2><p>目前沒有 Mac App：把三行指令貼進終端機就好。第一行需要先裝 <a href="https://brew.sh">Homebrew</a>；whisper-cpp 只有要處理說話內容時才用得到。沒用過終端機？<a href="https://github.com/ouyowu/siftcut/blob/main/docs/getting-started.zh-TW.md#1-安裝只做一次">從零上手</a>從打開視窗開始教。這個套件目前只在 macOS 上裝過。想從原始碼執行，請看 <a href="https://github.com/ouyowu/siftcut/blob/main/README.zh-TW.md#安裝">README</a>。</p><p>等 <code>siftcut doctor</code> 把每個工具都列成 <code>ok</code>，就把第四行裡的資料夾和歌換成你自己的再執行：從 Finder 把資料夾或歌拖進終端機視窗，路徑會自動打好。第一次執行會下載大約 250 MB 的模型（只下載一次），並顯示每個模型下載到哪裡。要剪對著鏡頭說話的影片，就不要加歌：<code>siftcut go ~/Footage/trip</code>（影片裡講中文時加上 <code>-l zh</code>）。跑完會列出產生的檔案。沒有另外設工作資料夾的話，它們在素材資料夾裡的 <code>.siftcut/export/</code>，Finder 預設不顯示，按 ⌘ + Shift + .（句點）才看得到。先看 <code>preview.mp4</code>，再開時間軸：Mac 上的 Resolve 點 Workspace → Scripts → SiftCut import；Final Cut Pro 點 File → Import → XML。</p>'),
('id="copy">Copy</button>','id="copy">複製</button>'),('<h2>Try it on the trip you never got round to editing.</h2><a class="btn" href="https://github.com/ouyowu/siftcut">Get it on GitHub</a>','<h2>拿那趟一直沒剪的<wbr>旅行素材<wbr>來試試看。</h2><a class="btn" href="https://github.com/ouyowu/siftcut">前往 GitHub</a>'),
('<span>SiftCut is free and open source, AGPL-3.0-or-later</span>','<span>SiftCut 免費、開源，AGPL-3.0-or-later 授權</span>'),('<a href="https://github.com/ouyowu/siftcut#readme">Documentation</a>','<a href="https://github.com/ouyowu/siftcut/blob/main/README.zh-TW.md">使用說明</a>'),('<a href="/compare/">How it compares</a>','<a href="/zh-tw/compare/">和其他工具的比較</a>'),('>Report a problem</a>','>回報問題</a>'),
('<a href="/compare/gling-eddie-ai-alternative/">Gling and Eddie AI</a>','<a href="/compare/gling-eddie-ai-alternative/" hreflang="en">和 Gling、Eddie AI 比（英文）</a>'),('<a href="/guides/travel-footage-to-music/">Travel footage to music</a>','<a href="/guides/travel-footage-to-music/" hreflang="en">旅行素材配音樂（英文）</a>'),('<a href="/guides/resolve-fcpxml-ai-rough-cut/">Resolve with an AI client</a>','<a href="/guides/resolve-fcpxml-ai-rough-cut/" hreflang="en">用 AI 剪進 Resolve（英文）</a>'),
# script strings
("head:'50 clips, 21 minutes, 11.5 GB',used:'19 used'","head:'50 支素材，21 分鐘，11.5 GB',used:'用到 19 支'"),("head:'63 clips, 66 minutes, 20.2 GB',used:'35 used'","head:'63 支素材，66 分鐘，20.2 GB',used:'用到 35 支'"),
("cap:'A real cut: 50 clips from a trip to Japan, cut to one minute of a song in 24 shots. No AI service was involved. SiftCut tagged the shots locally (tagging is Beta), left out the shaky and dark stretches, and put each cut on a beat. The note under the picture is the tag and quality score it worked from.'","cap:'這條時間軸是真的剪出來的：一趟日本行的 50 支素材，配一首歌剪成 1 分鐘、24 個鏡頭。過程沒有用到任何 AI 服務。SiftCut 在本機幫鏡頭打標籤（這項功能還是 Beta），排除晃動和太暗的部分，讓每個剪輯點都落在拍點上。畫面下方的說明，就是它依據的標籤和畫質分數。'"),
("out:'Not picked. Other shots fitted the song better'","out:'沒選上，其他鏡頭更合這首歌'"),
("cap:'A real cut: 50 shots, 8 minutes 19 seconds, five chapters. SiftCut measured the footage, set the cut points and exported the timeline. Claude, connected to SiftCut as the AI director, chose the shots from small grids of stills and wrote the reasons, translated here from Chinese. Playback shows about three seconds of each shot.'","cap:'這條時間軸是真的剪出來的：50 個鏡頭、8 分 19 秒、五個章節。SiftCut 負責分析素材、抓出剪輯點並匯出時間軸；接上 SiftCut 當 AI 導演的 Claude，看一格一格的縮圖挑鏡頭並寫下入選理由。這裡預覽時，每個鏡頭大約播三秒。'"),
("out:'Only its speech was judged, and none of it was used'","out:'這段只看了說話內容，最後都沒採用'"),
("'24 shots, one bar of the song each'","'24 個鏡頭，每個一小節'"),("'Song, 96 BPM. Camera sound muted'","'配樂，96 BPM。現場音已靜音'"),("`Song ${i}, a bed under the sound`","`第 ${i} 首歌，襯在現場音底下`"),
("`Clip ${i+1}, ${c[2]?'used':'left out'}`","`第 ${i+1} 支素材，${c[2]?'已選用':'未選用'}`"),
("const why=s[5]?s[5][0].toUpperCase()+s[5].slice(1).replace(/\\.$/,''):'A shot with someone in it'","const why=s[5]||'有人入鏡的鏡頭'"),("$('reason').textContent=hid&&!C.real?'A shot with someone in it':why","$('reason').textContent=hid&&!C.real?'有人入鏡的鏡頭':why"),
("`${D.c[s[0]-1][0]}, from ${mt(s[3])}`","`${D.c[s[0]-1][0]}，自 ${mt(s[3])} 起`"),("`Shot ${i+1} of ${N()}`","`第 ${i+1} / ${N()} 個鏡頭`"),("`Shot ${i+1}, ${hid?'person in frame':s[5]}`","`第 ${i+1} 個鏡頭，${hid?'畫面有人入鏡':s[5]}`"),
("on?'Pause':'Play the cut'","on?'暫停':'播放粗剪'"),("hits.length?`Used in shot${hits.length>1?'s':''} ${hits.join(', ')}.`:(c[4]||C.out)+'.'","hits.length?`用在第 ${hits.join('、')} 個鏡頭。`:(c[4]||C.out)+'。'"),
("$('copy').textContent='Copied'","$('copy').textContent='已複製'"),("$('copy').textContent='Select and copy'","$('copy').textContent='請手動選取複製'"),("setTimeout(()=>$('copy').textContent='Copy',1800)","setTimeout(()=>$('copy').textContent='複製',1800)"),
('--sans:Archivo,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif','--sans:Archivo,-apple-system,BlinkMacSystemFont,"PingFang TC","Noto Sans TC","Microsoft JhengHei",system-ui,sans-serif'),
('@font-face{font-family:Anton;','@font-face{font-family:"SiftCut TC";src:url(/assets/fonts/noto-tc-black.woff2) format("woff2");font-weight:900;font-display:swap}\n@font-face{font-family:Anton;')]
for a,b in Z: z=must(z,a,b)
left=re.findall(r'>([A-Za-z][A-Za-z ,.\'’:;-]{12,})<',re.sub(r'<(script|style|pre)[\s\S]*?</\1>','',z))
if left: print('UNTRANSLATED:',left)
zh=page(z,{'jp':jz,'sea':sz},'zh','/zh-tw/','og-zh-tw.jpg','/','English','en')
os.makedirs(OUT+'zh-tw',exist_ok=True); open(OUT+'index.html','w').write(en); open(OUT+'zh-tw/index.html','w').write(zh)
C=OUT+'assets/cut/'; shutil.rmtree(C,ignore_errors=True)
for d in ('jp/v','sea/v','left'): os.makedirs(C+d)
for f in ('jp/bin.webp','jp/cuts.webp','hero.webp','hero-m.webp','deer.webp'): shutil.copy(A+f,C+f)
for f in ('bin.webp','cuts.webp'): shutil.copy(A+f,C+'sea/'+f)
for f in os.listdir(A+'jp/v'): shutil.copy(A+'jp/v/'+f,C+'jp/v/'+f)
for f in os.listdir(A+'v'): shutil.copy(A+'v/'+f,C+'sea/v/'+f)
for f in os.listdir(A+'left'): shutil.copy(A+'left/'+f,C+'left/'+f)
shutil.copy(A+'page.css',OUT+'assets/page.css')  # the look the comparison pages and guides share
os.makedirs(OUT+'compare',exist_ok=True); shutil.copy(A+'compare.html',OUT+'compare/index.html')
os.makedirs(OUT+'zh-tw/compare',exist_ok=True); shutil.copy(A+'compare.zh-tw.html',OUT+'zh-tw/compare/index.html')
for f,p in (('article-gling-eddie-ai.html','compare/gling-eddie-ai-alternative'),('article-travel-footage-to-music.html','guides/travel-footage-to-music'),('article-resolve-ai-rough-cut.html','guides/resolve-fcpxml-ai-rough-cut'),('article-talking-head-rough-cut.html','guides/talking-head-rough-cut')):  # English articles
    os.makedirs(OUT+p,exist_ok=True); shutil.copy(A+f,OUT+p+'/index.html')
print('ok',len(en),len(zh))
