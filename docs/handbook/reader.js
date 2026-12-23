(() => {
  const box = document.querySelector('dialog');
  const big = box.querySelector('img');
  document.getElementById('print').onclick=()=>window.print();
  for (const img of document.querySelectorAll('figure img')){
    img.onclick=()=>{big.src=img.src;big.alt=img.alt;box.showModal();box.scrollTo(0,0);};
    img.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();img.click();}};
  }
  box.addEventListener('click',e=>{
    if(e.target===big)big.classList.toggle('native');
    else box.close();
  });
  box.addEventListener('close',()=>{big.classList.remove('native');big.removeAttribute('src');});
})();
