
import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import fetch from 'node-fetch';
import Database from 'better-sqlite3';

const app = express();
const PORT = process.env.PORT || 8080;
app.use(cors());
app.use(express.json({ limit: '1mb' }));

// ---------- DATA DIR & DB ----------
const DEFAULT_DIR = process.env.RENDER ? '/var/data' : '/app/data';
const DATA_DIR = process.env.DATA_DIR || DEFAULT_DIR;
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_FILE = path.join(DATA_DIR, 'bibloteka.sqlite');

function isWritable(dir) {
  try {
    const p = path.join(dir, '.__wtest');
    fs.writeFileSync(p, '1');
    fs.unlinkSync(p);
    return true;
  } catch (e) {
    return false;
  }
}

if (!isWritable(DATA_DIR)) {
  console.error(`[FATAL] DATA_DIR not writable: ${DATA_DIR}`);
  process.exit(1);
}

const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('busy_timeout = 3000');

const run = (sql, params=[]) => db.prepare(sql).run(params);
const get = (sql, params=[]) => db.prepare(sql).get(params);
const all = (sql, params=[]) => db.prepare(sql).all(params);

function ensureSchema() {
  run(`CREATE TABLE IF NOT EXISTS books (
    id INTEGER PRIMARY KEY,
    ext_key   TEXT UNIQUE,
    title     TEXT,
    author    TEXT,
    cover_url TEXT
  )`);

  run(`CREATE TABLE IF NOT EXISTS inventory (
    id INTEGER PRIMARY KEY,
    book_id    INTEGER NOT NULL,
    quantity   INTEGER DEFAULT 0,
    price      REAL,
    condition  TEXT,
    owner_name TEXT,
    owner_phone TEXT,
    owner_email TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  run(`CREATE TABLE IF NOT EXISTS listings (
    id INTEGER PRIMARY KEY,
    book_id      INTEGER NOT NULL,
    listing_type TEXT NOT NULL,  -- sell/rent/digital/buy
    price        REAL,
    condition    TEXT,
    contact_name  TEXT,
    contact_phone TEXT,
    contact_email TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  run(`CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY,
    book_id   INTEGER NOT NULL,
    author    TEXT,
    body      TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  run(`CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY,
    message   TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  run(`CREATE INDEX IF NOT EXISTS idx_inventory_book ON inventory(book_id)`);
  run(`CREATE INDEX IF NOT EXISTS idx_listings_book ON listings(book_id)`);
  run(`CREATE INDEX IF NOT EXISTS idx_comments_book ON comments(book_id)`);
  run(`CREATE INDEX IF NOT EXISTS idx_notif_created ON notifications(created_at)`);
}
ensureSchema();

function pushNotification(msg) {
  run(`INSERT INTO notifications (message) VALUES (?)`, [msg]);
  // Trim old (>1000) to keep DB small
  const row = get(`SELECT COUNT(*) c FROM notifications`);
  if (row && row.c > 1000) {
    const cut = row.c - 1000;
    run(`DELETE FROM notifications WHERE id IN (SELECT id FROM notifications ORDER BY id ASC LIMIT ?)`, [cut]);
  }
}

// ---------- DIAG ----------
app.get('/api/diag', (req,res)=>{
  try{
    const counts = {
      books: (get(`SELECT COUNT(*) c FROM books`)||{}).c||0,
      inventory: (get(`SELECT COUNT(*) c FROM inventory`)||{}).c||0,
      listings: (get(`SELECT COUNT(*) c FROM listings`)||{}).c||0,
      comments: (get(`SELECT COUNT(*) c FROM comments`)||{}).c||0,
      notifications: (get(`SELECT COUNT(*) c FROM notifications`)||{}).c||0,
    };
    res.json({ ok:true, driver:'sqlite', dataDir: DATA_DIR, dbFile: DB_FILE, writable: isWritable(DATA_DIR), counts });
  }catch(e){ res.status(500).json({ ok:false, error:String(e) }); }
});

app.post('/api/_debug_write', (req,res)=>{
  try{
    const msg = `debug ${Date.now()}`;
    run(`INSERT INTO notifications (message) VALUES (?)`, [msg]);
    res.json({ ok:true, message: msg });
  }catch(e){ res.status(500).json({ ok:false, error:String(e) }); }
});

// ---------- SEARCH (OpenLibrary + Google Books lite) ----------
async function searchOpenLibrary(q){
  const u = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=10&fields=key,title,author_name,cover_i`;
  const r = await fetch(u);
  const j = await r.json();
  return (j.docs||[]).map(d=>({
    ext_key: d.key, // e.g. /works/OL...
    title: d.title||'',
    author: (d.author_name||[]).join(', '),
    cover_url: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : null,
    source: 'openlibrary'
  }));
}
async function searchGoogleBooks(q){
  try{
    const u = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=10`;
    const r = await fetch(u);
    const j = await r.json();
    return (j.items||[]).map(it=>{
      const v = it.volumeInfo||{};
      let cover = (v.imageLinks && (v.imageLinks.thumbnail||v.imageLinks.smallThumbnail)) || null;
      return {
        ext_key: it.id ? `/google/${it.id}` : null,
        title: v.title||'',
        author: (v.authors||[]).join(', '),
        cover_url: cover,
        source: 'google'
      };
    });
  }catch(e){
    return [];
  }
}
app.get('/api/search', async (req,res)=>{
  const q = (req.query.q||'').trim();
  if(!q) return res.json([]);
  try{
    const [ol, gb] = await Promise.all([searchOpenLibrary(q), searchGoogleBooks(q)]);
    // dedupe by (title+author)
    const seen=new Set();
    const out=[];
    for(const it of [...ol, ...gb]){
      const key=(it.title+'|'+it.author).toLowerCase();
      if(!seen.has(key)){
        seen.add(key);
        out.push(it);
      }
    }
    res.json(out);
  }catch(e){
    res.status(500).json({ error:String(e) });
  }
});

// ---------- BOOKS ----------
app.post('/api/books/upsert', (req,res)=>{
  try{
    const b = req.body||{};
    const { id, ext_key, title, author, cover_url } = b;
    if (id) {
      const row = get(`SELECT * FROM books WHERE id=?`, [id]);
      if (row) return res.json({ ok:true, id: row.id, book: row });
    }
    let row = null;
    if (ext_key) row = get(`SELECT * FROM books WHERE ext_key=?`, [ext_key]);
    if (!row && title) row = get(`SELECT * FROM books WHERE title=? AND IFNULL(author,'')=IFNULL(?, '')`, [title, author||'']);
    if (!row) {
      run(`INSERT INTO books (ext_key,title,author,cover_url) VALUES (?,?,?,?)`, [ext_key||null, title||null, author||null, cover_url||null]);
      row = get(`SELECT * FROM books WHERE rowid=last_insert_rowid()`);
    }
    res.json({ ok:true, id: row.id, book: row });
  }catch(e){ res.status(500).json({ error:String(e) }); }
});

app.get('/api/books/:id', (req,res)=>{
  const id = Number(req.params.id);
  const b = get(`SELECT * FROM books WHERE id=?`, [id]);
  if(!b) return res.status(404).json({ error:'not found' });
  res.json(b);
});

app.get('/api/books/:id/availability', (req,res)=>{
  const id = Number(req.params.id);
  const inv = all(`SELECT * FROM inventory WHERE book_id=? ORDER BY id DESC`, [id]);
  const lis = all(`SELECT * FROM listings WHERE book_id=? ORDER BY id DESC`, [id]);
  res.json({ inventory: inv, listings: lis });
});

// ---------- COMMENTS ----------
app.get('/api/books/:id/comments', (req,res)=>{
  const id = Number(req.params.id);
  const rows = all(`SELECT * FROM comments WHERE book_id=? ORDER BY id DESC LIMIT 50`, [id]);
  res.json(rows);
});

app.post('/api/books/:id/comments', (req,res)=>{
  try{
    const id = Number(req.params.id);
    const { author, body } = req.body||{};
    if(!id || !body) return res.status(400).json({ error:'missing book_id or body' });
    run(`INSERT INTO comments (book_id, author, body) VALUES (?,?,?)`, [id, author||'Anonim', body]);
    pushNotification(`${author||'Dikush'} komentoi për librin (ID ${id})`);
    res.json({ ok:true });
  }catch(e){ res.status(500).json({ error:String(e) }); }
});

// ---------- LISTINGS ----------
app.post('/api/listings', (req,res)=>{
  try{
    const b=req.body||{};
    b.contact_name = b.contact_name || b.sellerName || b.contactName || null;
    b.contact_phone = b.contact_phone || b.sellerPhone || b.contactPhone || null;
    b.contact_email = b.contact_email || b.sellerEmail || b.contactEmail || null;
    b.listing_type = b.listing_type || b.listingType;

    let book_id = b.book_id;
    if(!book_id && b.book){
      const f = get(`SELECT id FROM books WHERE ext_key=?`, [b.book.ext_key||null]);
      if(f) book_id = f.id;
    }
    if(!book_id && (b.book||{}).title){
      run(`INSERT INTO books (ext_key,title,author,cover_url) VALUES (?,?,?,?)`, [ (b.book||{}).ext_key||null, (b.book||{}).title, (b.book||{}).author||null, (b.book||{}).cover_url||null ]);
      book_id = get(`SELECT id FROM books WHERE rowid=last_insert_rowid()`).id;
    }
    if(!book_id) return res.status(400).json({ error:'missing book_id' });
    if(!b.listing_type) return res.status(400).json({ error:'missing listing_type' });
    const price = (b.price!=null)? Number(b.price) : null;
    run(`INSERT INTO listings (book_id, listing_type, price, condition, contact_name, contact_phone, contact_email) VALUES (?,?,?,?,?,?,?)`,
      [book_id, b.listing_type, price, b.condition||null, b.contact_name, b.contact_phone, b.contact_email]);
    const book = get(`SELECT title FROM books WHERE id=?`, [book_id]) || {};
    const action = (b.listing_type==='buy')?'po kërkon librin':'shtoi njoftim për librin';
    pushNotification(`${b.contact_name||'Dikush'} ${action} "${book.title||('ID '+book_id)}" · tel: ${b.contact_phone||'-'} · email: ${b.contact_email||'-'}`);
    const row = get(`SELECT * FROM listings WHERE rowid=last_insert_rowid()`);
    res.json({ ok:true, id: row.id });
  }catch(e){ res.status(500).json({ error:String(e) }); }
});

// ---------- INVENTORY ----------
app.post('/api/inventory', (req,res)=>{
  try{
    const b=req.body||{};
    b.owner_name = b.owner_name || b.sellerName || b.ownerName || null;
    b.owner_phone = b.owner_phone || b.sellerPhone || b.ownerPhone || null;
    b.owner_email = b.owner_email || b.sellerEmail || b.ownerEmail || null;

    let book_id = b.book_id;
    if(!book_id && b.book){
      const f = get(`SELECT id FROM books WHERE ext_key=?`, [b.book.ext_key||null]);
      if(f) book_id = f.id;
    }
    if(!book_id && (b.book||{}).title){
      run(`INSERT INTO books (ext_key,title,author,cover_url) VALUES (?,?,?,?)`, [ (b.book||{}).ext_key||null, (b.book||{}).title, (b.book||{}).author||null, (b.book||{}).cover_url||null ]);
      book_id = get(`SELECT id FROM books WHERE rowid=last_insert_rowid()`).id;
    }
    if(!book_id) return res.status(400).json({ error:'missing book_id' });
    const qty = Number(b.quantity||0);
    const price = (b.price!=null)? Number(b.price) : null;
    run(`INSERT INTO inventory (book_id, quantity, price, condition, owner_name, owner_phone, owner_email) VALUES (?,?,?,?,?,?,?)`,
      [book_id, qty, b.condition||null, price, b.owner_name, b.owner_phone, b.owner_email]);
    const book = get(`SELECT title FROM books WHERE id=?`, [book_id]) || {};
    pushNotification(`${b.owner_name||'Dikush'} shtoi në inventar "${book.title||('ID '+book_id)}" (${qty} copë) · tel: ${b.owner_phone||'-'} · email: ${b.owner_email||'-'}`);
    const row = get(`SELECT * FROM inventory WHERE rowid=last_insert_rowid()`);
    res.json({ ok:true, id: row.id });
  }catch(e){ res.status(500).json({ error:String(e) }); }
});

// ---------- NOTIFICATIONS ----------
app.get('/api/notifications', (req,res)=>{
  const limit = Math.min(parseInt(req.query.limit||'10',10), 50);
  const rows = all(`SELECT * FROM notifications ORDER BY id DESC LIMIT ?`, [limit]);
  res.json(rows);
});

// ---------- STATIC ----------
app.use(express.static(path.join(process.cwd(), 'server/public')));

app.get('*', (req,res)=>{
  res.sendFile(path.join(process.cwd(), 'server/public/index.html'));
});

app.listen(PORT, ()=>{
  console.log(`Bibloteka (SQLite) ready on :${PORT}`);
  console.log(`DB: ${DB_FILE}`);
});
