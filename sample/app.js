/* Sample app: proves JS, localStorage, canvas animation and fetch all work. */
'use strict';

console.log('نمونهٔ آزمایشی بارگذاری شد ✅');

// 1) counter with localStorage
var countEl = document.getElementById('count');
var value = parseInt(localStorage.getItem('hr-demo-count') || '0', 10);
function render() { countEl.textContent = String(value); }
document.getElementById('plus').addEventListener('click', function () {
  value++; localStorage.setItem('hr-demo-count', String(value)); render();
  console.log('شمارنده:', value);
});
document.getElementById('minus').addEventListener('click', function () {
  value--; localStorage.setItem('hr-demo-count', String(value)); render();
});
render();

// 2) canvas animation
var canvas = document.getElementById('canvas');
var ctx = canvas.getContext('2d');
var balls = [];
for (var i = 0; i < 6; i++) {
  balls.push({
    x: Math.random() * canvas.width,
    y: Math.random() * canvas.height,
    vx: (Math.random() - 0.5) * 3,
    vy: (Math.random() - 0.5) * 3,
    r: 7 + Math.random() * 9,
    hue: Math.floor(Math.random() * 360)
  });
}
function tick() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  balls.forEach(function (b) {
    b.x += b.vx; b.y += b.vy;
    if (b.x < b.r || b.x > canvas.width - b.r) b.vx *= -1;
    if (b.y < b.r || b.y > canvas.height - b.r) b.vy *= -1;
    var g = ctx.createRadialGradient(b.x, b.y, 1, b.x, b.y, b.r);
    g.addColorStop(0, 'hsl(' + b.hue + ',90%,75%)');
    g.addColorStop(1, 'hsl(' + b.hue + ',90%,45%)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    ctx.fill();
  });
  requestAnimationFrame(tick);
}
tick();

// 3) fetch a relative JSON file
fetch('data.json')
  .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
  .then(function (data) {
    document.getElementById('data').textContent = '📦 ' + data.message + ' (نسخهٔ ' + data.version + ')';
    console.log('data.json دریافت شد:', data);
  })
  .catch(function (err) {
    document.getElementById('data').textContent = '❌ خطا در fetch: ' + err.message;
    console.error('fetch error:', err);
  });
