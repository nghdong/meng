# Hàm dùng chung cho tests/e2e/regress.sh: điều khiển Chromium ẩn đã nạp extension thật qua agent-browser.
export PATH="$HOME/.local/node/bin:$PATH"
export AGENT_BROWSER_SESSION=meng-e2e
E2E="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT="$(git -C "$E2E" rev-parse --show-toplevel)"
WORK="${TMPDIR:-/tmp}/meng-e2e"
PROFILE="$WORK/profile"
mkdir -p "$WORK"
# Id của extension giải nén suy ra từ đường dẫn thư mục.
ID=$(python3 -c "
import hashlib,sys
h=hashlib.sha256(sys.argv[1].encode()).hexdigest()[:32]
print(''.join(chr(ord('a')+int(c,16)) for c in h))" "$EXT")
# rect <el id> <từ>: toạ độ màn hình của từ trong phần tử
rect() { agent-browser eval "(()=>{const el=document.getElementById('$1');const w=document.createTreeWalker(el,4);let n;while(n=w.nextNode()){const i=n.data.indexOf('$2');if(i>=0){const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+'$2'.length);n.parentElement.scrollIntoView({block:'center'});const b=r.getBoundingClientRect();return [b.left,b.top,b.right,b.bottom].map(Math.round).join(' ')}}return ''})()" | tr -d '"'; }
# select_text <el id> <chữ>: kéo chuột để bôi đen (chuột thật)
select_text() { read l t r b <<<"$(rect "$1" "$2")"; y=$(( (t+b)/2 ));
  agent-browser mouse move $((l+1)) $y >/dev/null; agent-browser mouse down left >/dev/null; agent-browser mouse move $((r-1)) $y >/dev/null; agent-browser mouse up left >/dev/null; sleep 0.2; }
log_count() { curl -s http://127.0.0.1:8770/__log | python3 -c "import json,sys; d=json.load(sys.stdin); print(len(d), [ (x['host'].split(':')[0].split('.')[1], x['q']) for x in d])"; }
hl() { agent-browser eval '(()=>{const o={};for(const [k,v] of CSS.highlights){o[k]=[...v].map(r=>r.toString().slice(0,40))}return JSON.stringify(o)})()' | sed 's/\\"/"/g'; }
tra() { select_text "$1" "$2"; read l t r b <<<"$(rect "$1" "$2")"; agent-browser mouse move $((r+17)) $((b+17)) >/dev/null; agent-browser mouse down left >/dev/null; agent-browser mouse up left >/dev/null; sleep ${3:-1.2}; }
clearsel() { agent-browser mouse move 5 5 >/dev/null; agent-browser eval 'document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));1' >/dev/null; agent-browser eval 'getSelection().removeAllRanges();1' >/dev/null; sleep .4; }
tra2() { clearsel; tra "$@"; }
# hover_at <el> <từ>: di chuột vào giữa từ, chờ popup
hover_at() { read l t r b <<<"$(rect "$1" "$2")"; agent-browser mouse move $(( (l+r)/2 )) $(( (t+b)/2 )) >/dev/null; sleep ${3:-0.6}; }
meng_text() { agent-browser snapshot 2>&1 | awk '/^- generic/{f=0} {if(p) print} /Load more/{p=1}'; }
cdp_port() { agent-browser get cdp-url 2>/dev/null | sed -E 's#.*:([0-9]+)/.*#\1#'; }
panel() { node "$E2E/panel.mjs" $(cdp_port) "$1"; }
ptext() { panel "document.body.innerText"; }
restart() { agent-browser close >/dev/null 2>&1; sleep .5; agent-browser --extension "$EXT" --profile "$PROFILE" --args "--headless=new
--window-size=1200,1000
--ignore-certificate-errors
--host-resolver-rules=MAP translate.googleapis.com 127.0.0.1:8771,MAP api.dictionaryapi.dev 127.0.0.1:8771,MAP api.anthropic.com 127.0.0.1:8771" open "$1" 2>&1 | tail -1; sleep 1.2; front "$1"; }
front() { node "$E2E/front.mjs" $(cdp_port) "${1%%[?#]*}" >/dev/null; sleep .2; }
# click_text <nhãn>: bấm phần tử có nhãn này trong snapshot của trang
click_text() { R=$(agent-browser snapshot -i | grep "$1" | sed -E 's/.*ref=(e[0-9]+).*/\1/'); agent-browser click @$R >/dev/null; }
open_panel() { hover_at "$1" "$2"; click_text 'Chi tiết'; sleep 1.2; }
pclick() { panel "[...document.querySelectorAll('$1')].find(e=>e.textContent.includes('$2')).click()" >/dev/null; sleep ${3:-.5}; }
