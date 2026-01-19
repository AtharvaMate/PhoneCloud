const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs-extra");
const archiver = require("archiver");
const passport = require("passport");
const GoogleStrategy = require("passport-google-oauth20").Strategy;
const session = require("express-session");
const { v4: uuidv4 } = require("uuid");

const app = express();
const PORT = 3000;

// ========== CHANGE THESE ==========
const GOOGLE_CLIENT_ID = "PASTE_YOUR_CLIENT_ID_HERE";
const GOOGLE_CLIENT_SECRET = "PASTE_YOUR_CLIENT_SECRET_HERE";
// ==================================

const ROOT = path.join(__dirname, "uploads");
const USERS_DIR = path.join(ROOT, "users");
const SHARES_FILE = path.join(ROOT, "shares.json");

fs.ensureDirSync(USERS_DIR);
if (!fs.existsSync(SHARES_FILE)) fs.writeJsonSync(SHARES_FILE, {});

// ======= SESSION =======
app.use(session({
  secret: "phone-cloud-secret",
  resave: false,
  saveUninitialized: false
}));

app.use(passport.initialize());
app.use(passport.session());
app.use(express.urlencoded({ extended: true }));

// ======= GOOGLE AUTH =======
passport.use(new GoogleStrategy({
  clientID: GOOGLE_CLIENT_ID,
  clientSecret: GOOGLE_CLIENT_SECRET,
  callbackURL: "/auth/google/callback"
},
(accessToken, refreshToken, profile, done) => {
  return done(null, profile);
}));

passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((obj, done) => done(null, obj));

const requireLogin = (req, res, next) =>
  req.isAuthenticated() ? next() : res.redirect("/login");

// ======= PER-USER STORAGE =======
function getUserRoot(email){
  const dir = path.join(USERS_DIR, email);
  fs.ensureDirSync(dir);
  return dir;
}

// ======= MULTER STORAGE =======
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const user = req.user.emails[0].value;
    const folder = req.body.folder || "";
    const dest = path.join(getUserRoot(user), folder);
    fs.ensureDirSync(dest);
    cb(null, dest);
  },
  filename: (req, file, cb) => {
    cb(null, Date.now() + "-" + file.originalname);
  }
});

const upload = multer({ storage });

// ======= LOGIN ROUTES =======
app.get("/login", (req, res) => {
  res.send(`
  <h2>Login to Phone Cloud</h2>
  <a href="/auth/google">Sign in with Google</a>
  `);
});

app.get("/auth/google",
  passport.authenticate("google", { scope: ["profile", "email"] })
);

app.get("/auth/google/callback",
  passport.authenticate("google", { failureRedirect: "/login" }),
  (req, res) => res.redirect("/")
);

// ======= MAIN UI (FOLDER NAVIGATION) =======
app.get("/", requireLogin, (req, res) => {
  res.send(`
<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Phone Cloud</title>
<style>
body{font-family:Arial;background:#111;color:white;padding:15px;}
.card{background:#1a1a1a;padding:15px;border-radius:10px;margin-bottom:10px;}
button{padding:10px;border:none;border-radius:8px;}
.grid{display:grid;grid-template-columns:repeat(auto-fill,120px);gap:10px;}
img{width:120px;height:120px;object-fit:cover;border-radius:8px;}
.folder{background:#222;padding:10px;border-radius:8px;cursor:pointer;}
.path{color:#00ffcc;}
.share{background:#0066ff;color:white;}
</style>
</head>
<body>

<h2>📱 Phone Cloud</h2>
<div id="breadcrumb" class="path"></div>

<div class="card">
<b>Create Folder</b><br>
<input id="newFolder" placeholder="folder name"/>
<button onclick="createFolder()">Create</button>
</div>

<div class="card">
<b>Upload Files</b><br>
<input type="file" id="files" multiple><br><br>
<button onclick="upload()">Upload</button>
</div>

<h3>Folders</h3>
<div id="folders"></div>

<h3>Files</h3>
<div class="grid" id="filesList"></div>

<button onclick="downloadAll()">Download This Folder as ZIP</button>

<script>
let currentPath = "";

async function load(){
  const r = await fetch('/api/list?path='+encodeURIComponent(currentPath));
  const d = await r.json();

  document.getElementById('breadcrumb').innerText =
    "📁 / " + (currentPath || "root");

  document.getElementById('folders').innerHTML =
    d.folders.map(f =>
      '<div class="folder" onclick="openFolder(\\''+f+'\\')">📁 '+f+'</div>'
    ).join('');

  document.getElementById('filesList').innerHTML =
    d.files.map(f=>{
      const img = f.match(/(jpg|png|jpeg|gif)$/i);
      const filePath = encodeURIComponent(currentPath + "/" + f);
      return img 
        ? '<div><a href="/files?path='+filePath+'"><img src="/files?path='+filePath+'"></a><br><button class="share" onclick="share(\\''+filePath+'\\')">Share</button></div>'
        : '<div><a style="color:white" href="/files?path='+filePath+'">'+f+'</a><br><button class="share" onclick="share(\\''+filePath+'\\')">Share</button></div>';
    }).join('');
}

function openFolder(name){
  currentPath = currentPath ? currentPath + "/" + name : name;
  load();
}

async function createFolder(){
  const name = document.getElementById('newFolder').value;
  await fetch('/api/folder', {
    method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body: 'path='+encodeURIComponent(currentPath)+'&name='+encodeURIComponent(name)
  });
  load();
}

async function upload(){
  const form = new FormData();
  for(let f of files.files) form.append('file', f);
  form.append('folder', currentPath);

  await fetch('/upload', {method:'POST', body:form});
  load();
}

async function share(filePath){
  const r = await fetch('/api/share?path='+filePath);
  const d = await r.json();
  alert("Share link copied!\\n" + d.link);
}

function downloadAll(){
  window.location='/download-all?path='+encodeURIComponent(currentPath);
}

load();
</script>
</body>
</html>
`);
});

// ======= LIST FOLDERS + FILES =======
app.get("/api/list", requireLogin, async (req, res) => {
  const user = req.user.emails[0].value;
  const base = getUserRoot(user);
  const p = path.join(base, req.query.path || "");

  const items = await fs.readdir(p);
  let folders = [];
  let files = [];

  for (let i of items){
    const full = path.join(p, i);
    if ((await fs.lstat(full)).isDirectory()) folders.push(i);
    else files.push(i);
  }

  res.json({ folders, files });
});

// ======= CREATE FOLDER =======
app.post("/api/folder", requireLogin, async (req, res) => {
  const user = req.user.emails[0].value;
  const folder = path.join(getUserRoot(user), req.body.path || "", req.body.name);
  await fs.ensureDir(folder);
  res.send("ok");
});

// ======= UPLOAD =======
app.post("/upload", requireLogin, upload.array("file"), (req, res) => {
  res.send("ok");
});

// ======= SERVE FILES (PRIVATE) =======
app.get("/files", requireLogin, async (req, res) => {
  const user = req.user.emails[0].value;
  const file = path.join(getUserRoot(user), req.query.path);
  res.sendFile(file);
});

// ======= CREATE SHARE LINK =======
app.get("/api/share", requireLogin, async (req, res) => {
  const user = req.user.emails[0].value;
  const filePath = req.query.path;
  const id = uuidv4();

  const shares = await fs.readJson(SHARES_FILE);
  shares[id] = { user, filePath };
  await fs.writeJson(SHARES_FILE, shares);

  const link = `${req.protocol}://${req.get("host")}/share/${id}`;
  res.json({ link });
});

// ======= PUBLIC SHARE DOWNLOAD =======
app.get("/share/:id", async (req, res) => {
  const shares = await fs.readJson(SHARES_FILE);
  const s = shares[req.params.id];

  if (!s) return res.status(404).send("Invalid link");

  const file = path.join(getUserRoot(s.user), s.filePath);
  res.download(file);
});

// ======= DOWNLOAD FOLDER AS ZIP =======
app.get("/download-all", requireLogin, (req, res) => {
  const user = req.user.emails[0].value;
  const folder = path.join(getUserRoot(user), req.query.path || "");

  res.setHeader("Content-Type","application/zip");
  res.setHeader("Content-Disposition","attachment; filename=folder.zip");

  const archive = archiver("zip", {zlib:{level:9}});
  archive.pipe(res);
  archive.directory(folder, false);
  archive.finalize();
});

app.listen(PORT, "0.0.0.0", () =>
  console.log("Server running on port " + PORT)
);
