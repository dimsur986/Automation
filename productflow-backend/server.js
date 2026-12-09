const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = 3000;
const DATA_FILE = path.join(__dirname, 'data', 'items.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function readItems() {
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify([], null, 2));
  }
  return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}

function writeItems(items) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(items, null, 2));
}

app.get('/api/items', (req, res) => {
  res.json(readItems());
});

app.post('/api/items', (req, res) => {
  const { title } = req.body;
  if (!title || !title.trim()) {
    return res.status(400).json({ error: 'Judul item wajib diisi' });
  }
  const items = readItems();
  const newItem = {
    id: Date.now(),
    title: title.trim(),
    done: false
  };
  items.push(newItem);
  writeItems(items);
  res.status(201).json(newItem);
});

app.listen(PORT, () => {
  console.log(`Server berjalan di http://localhost:${PORT}`);
});
