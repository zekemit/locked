const raw = location.hash.slice(1);
document.getElementById('domain').textContent = raw;
document.body.dataset.ok = '1';
document.body.dataset.css = getComputedStyle(document.documentElement).getPropertyValue('--loaded').trim();
document.fonts.load('16px Geist').then(() => { document.body.dataset.font = String(document.fonts.check('16px Geist')); });
