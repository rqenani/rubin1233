
const els = {
  q: document.getElementById('q'),
  btnSearch: document.getElementById('btnSearch'),
  results: document.getElementById('results'),
  ticker: document.getElementById('ticker'),
  addListingBtn: document.getElementById('addListingBtn'),
  modal: document.getElementById('modal'),
  closeModal: document.getElementById('closeModal'),
  chosen: document.getElementById('chosen'),
  listingType: document.getElementById('listingType'),
  listingPrice: document.getElementById('listingPrice'),
  listingCondition: document.getElementById('listingCondition'),
  sellerName: document.getElementById('sellerName'),
  sellerPhone: document.getElementById('sellerPhone'),
  sellerEmail: document.getElementById('sellerEmail'),
  submitListing: document.getElementById('submitListing'),
};

let selectedBook = null;
function fmt(s){ return (s||'').toString(); }

async function refreshTicker(){
  try{
    const rows = await fetch('/api/notifications?limit=10').then(r=>r.json());
    els.ticker.innerHTML='';
    rows.forEach(r=>{
      const div=document.createElement('div');
      div.className='py-1';
      div.textContent = r.message;
      els.ticker.appendChild(div);
    });
  }catch(e){ /* ignore */ }
}

async function doSearch(){
  const q = els.q.value.trim();
  if(!q){ els.results.innerHTML=''; return; }
  els.results.innerHTML = '<div class="col-span-full p-4 text-sm text-slate-500">Duke kërkuar…</div>';
  const items = await fetch('/api/search?q='+encodeURIComponent(q)).then(r=>r.json());
  els.results.innerHTML='';
  items.forEach(b=>{
    const card=document.createElement('div');
    card.className='bg-white p-3 rounded-xl shadow';
    card.innerHTML = `
      <img src="${fmt(b.cover_url)||'https://placehold.co/300x420?text=Kopertina'}" class="w-full h-48 object-cover rounded mb-2">
      <div class="font-bold">${fmt(b.title)}</div>
      <div class="text-sm text-slate-600">${fmt(b.author)}</div>
      <div class="mt-2 flex gap-2">
        <button class="px-3 py-1 rounded bg-blue-600 text-white text-sm">Shiko</button>
        <button class="px-3 py-1 rounded bg-green-600 text-white text-sm">Shto Njoftim</button>
      </div>
    `;
    const [btnView, btnAdd] = card.querySelectorAll('button');
    btnView.addEventListener('click', ()=> openBook(b));
    btnAdd.addEventListener('click', ()=> openListingModal(b));
    els.results.appendChild(card);
  });
}

async function openBook(b){
  // upsert to get id
  const up = await fetch('/api/books/upsert',{
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ ext_key:b.ext_key, title:b.title, author:b.author, cover_url:b.cover_url })
  }).then(r=>r.json());
  if(!up || !up.id){ alert('S’u krijua libri'); return; }
  const id = up.id;
  const avail = await fetch(`/api/books/${id}/availability`).then(r=>r.json());
  const inv = avail.inventory||[];
  const lis = avail.listings||[];
  let text = `Kush e ka në gjendje për "${b.title}"\n\n`;
  if(inv.length===0 && lis.length===0){ text += '— Nuk ka ende njoftime.\n'; }
  if(inv.length>0){
    text += 'Inventar:\n';
    inv.forEach(x=>{ text += `- ${x.owner_name||'Dikush'}: ${x.quantity||0} copë, ${x.price||'-'} Lekë, ${x.condition||'-'} (tel:${x.owner_phone||'-'} email:${x.owner_email||'-'})\n`; });
  }
  if(lis.length>0){
    text += '\nListime:\n';
    lis.forEach(x=>{ text += `- ${x.contact_name||'Dikush'}: ${x.listing_type} ${x.price||'-'} Lekë, ${x.condition||'-'} (tel:${x.contact_phone||'-'} email:${x.contact_email||'-'})\n`; });
  }
  alert(text);
}

function openListingModal(b){
  selectedBook = b;
  els.chosen.textContent = `${b.title} — ${b.author}`;
  els.modal.classList.remove('hidden');
  els.modal.classList.add('flex');
}

function closeModal(){
  els.modal.classList.add('hidden');
  els.modal.classList.remove('flex');
}

async function submitListing(){
  if(!selectedBook){ alert('S’ka libër'); return; }
  const up = await fetch('/api/books/upsert',{
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ ext_key:selectedBook.ext_key, title:selectedBook.title, author:selectedBook.author, cover_url:selectedBook.cover_url })
  }).then(r=>r.json());
  if(!up || !up.id){ alert('S’u krijua libri'); return; }
  const id = up.id;
  const payload = {
    book_id: id,
    listing_type: els.listingType.value,
    price: els.listingPrice.value? Number(els.listingPrice.value): null,
    condition: els.listingCondition.value || null,
    contact_name: els.sellerName.value.trim()||null,
    contact_phone: els.sellerPhone.value.trim()||null,
    contact_email: els.sellerEmail.value.trim()||null,
  };
  const r = await fetch('/api/listings',{ method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(payload)}).then(r=>r.json());
  if(!r || r.error){ alert(r && r.error || 'Gabim në publikim'); return; }
  closeModal();
  await refreshTicker();
  alert('Njoftimi u publikua!');
}

// Events
els.btnSearch.addEventListener('click', doSearch);
els.q.addEventListener('keypress', e=>{ if(e.key==='Enter') doSearch(); });
els.addListingBtn.addEventListener('click', ()=>{
  if(!els.results.firstChild){ alert('Kërko një libër ose shto manualisht nëpërmjet kërkimit'); }
});
els.closeModal.addEventListener('click', closeModal);
els.submitListing.addEventListener('click', submitListing);

// Boot
refreshTicker();
setInterval(refreshTicker, 5000);
