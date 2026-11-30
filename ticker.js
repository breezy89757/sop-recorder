// 在 Worker 裡計時:使用者切到別的視窗時,頁面的 timer 會被瀏覽器放慢
let timer = null;
onmessage = ({ data }) => {
  clearInterval(timer);
  if (data > 0) timer = setInterval(() => postMessage(0), data);
};
