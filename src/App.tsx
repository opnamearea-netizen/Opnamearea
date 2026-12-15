import { useEffect, useMemo, useRef, useState } from "react";
import { Html5Qrcode } from "html5-qrcode";
import {
  Camera, Check, Download, LogOut, PackageSearch, ScanLine,
  Store, Upload, UserRound, XCircle
} from "lucide-react";
import { hasSupabaseConfig, supabase } from "./lib/supabase";

type Profile = { id: string; full_name: string | null; role: "admin" | "manager" | "staff"; store_id: string | null };
type StoreRow = { id: string; name: string };
type StockRow = { imei: string; brand: string; type: string; found: boolean; method: string; time: string };
type SessionRow = { id: string; name: string; store_id: string; started_at: string; ended_at: string | null; status: "active" | "closed" };

const normalizeImei = (value: unknown) => String(value ?? "").trim().replace(/[\s-]/g, "");

function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(value); value = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(value); value = "";
      if (row.some(cell => cell.trim())) rows.push(row);
      row = [];
    } else value += char;
  }
  row.push(value);
  if (row.some(cell => cell.trim())) rows.push(row);
  return rows;
}

function exportCsv(filename: string, rows: Array<Record<string, string | number>>) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const escape = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;
  const csv = [headers.map(escape).join(","), ...rows.map(row => headers.map(h => escape(row[h] ?? "")).join(","))].join("\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = filename; anchor.click();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [session, setSession] = useState<any>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [stores, setStores] = useState<StoreRow[]>([]);
  const [storeId, setStoreId] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ text: "Siap digunakan.", type: "neutral" });
  const [stock, setStock] = useState<StockRow[]>([]);
  const [activeSession, setActiveSession] = useState<SessionRow | null>(null);
  const [sessionName, setSessionName] = useState("");
  const [imei, setImei] = useState("");
  const [duplicates, setDuplicates] = useState(0);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [history, setHistory] = useState<SessionRow[]>([]);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const notify = (text: string, type = "neutral") => setMessage({ text, type });

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => setSession(nextSession));
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!supabase || !session) return;
    (async () => {
      const { data: profileData, error } = await supabase
        .from("profiles").select("id,full_name,role,store_id").eq("id", session.user.id).maybeSingle();
      if (error) { notify(error.message, "bad"); return; }
      if (!profileData) { notify("Akunnya belum memiliki profil/toko. Hubungi administrator.", "bad"); return; }
      setProfile(profileData as Profile);
      if (profileData.store_id) setStoreId(profileData.store_id);
      const { data: storeData, error: storeError } = await supabase
        .from("stores").select("id,name").order("name");
      if (!storeError) setStores((storeData ?? []) as StoreRow[]);
    })();
  }, [session]);

  const loadStock = async (selectedStore = storeId) => {
    if (!supabase || !selectedStore) return;
    const { data, error } = await supabase
      .from("stock_items").select("imei,brand,device_type").eq("store_id", selectedStore).order("imei");
    if (error) { notify(error.message, "bad"); return; }
    setStock((data ?? []).map((row: any) => ({
      imei: normalizeImei(row.imei), brand: row.brand || "-", type: row.device_type || "-",
      found: false, method: "", time: ""
    })));
  };

  const loadHistory = async (selectedStore = storeId) => {
    if (!supabase || !selectedStore) return;
    const { data } = await supabase
      .from("opname_sessions").select("*").eq("store_id", selectedStore).order("started_at", { ascending: false }).limit(50);
    setHistory((data ?? []) as SessionRow[]);
  };

  useEffect(() => {
    if (!storeId) return;
    loadStock(storeId);
    loadHistory(storeId);
  }, [storeId]);

  const foundCount = useMemo(() => stock.filter(row => row.found).length, [stock]);
  const progress = stock.length ? Math.round(foundCount / stock.length * 100) : 0;
  const filteredStock = useMemo(() => stock.filter(row => {
    const matchesFilter = filter === "all" || (filter === "found" && row.found) || (filter === "missing" && !row.found);
    const query = search.trim().toLowerCase();
    const matchesSearch = !query || [row.imei, row.brand, row.type].join(" ").toLowerCase().includes(query);
    return matchesFilter && matchesSearch;
  }), [stock, filter, search]);

  async function signIn(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) notify(error.message, "bad");
    setBusy(false);
  }

  async function signOut() {
    await supabase?.auth.signOut();
    setProfile(null); setStoreId(""); setActiveSession(null);
  }

  async function importCsv(file: File) {
    if (!storeId) { notify("Pilih toko terlebih dahulu.", "bad"); return; }
    const text = await file.text();
    const rows = parseCsv(text);
    if (rows.length < 2) { notify("CSV tidak memiliki data.", "bad"); return; }
    const headers = rows[0].map(header => header.trim().toLowerCase());
    const imeiIndex = headers.findIndex(h => /imei|serial|sn/.test(h));
    const brandIndex = headers.findIndex(h => /brand|merek/.test(h));
    const typeIndex = headers.findIndex(h => /tipe|type|model/.test(h));
    if (imeiIndex < 0) { notify("Kolom IMEI tidak ditemukan di header CSV.", "bad"); return; }
    const unique = new Map<string, { imei: string; brand: string | null; device_type: string | null }>();
    rows.slice(1).forEach(row => {
      const imeiValue = normalizeImei(row[imeiIndex]);
      if (imeiValue) unique.set(imeiValue, {
        imei: imeiValue,
        brand: brandIndex >= 0 ? row[brandIndex]?.trim() || null : null,
        device_type: typeIndex >= 0 ? row[typeIndex]?.trim() || null : null
      });
    });
    const items = [...unique.values()].map(item => ({ ...item, store_id: storeId }));
    if (!items.length) { notify("Tidak ada IMEI valid pada file.", "bad"); return; }
    setBusy(true);
    const { error } = await supabase!.from("stock_items").upsert(items, { onConflict: "store_id,imei" });
    setBusy(false);
    if (error) { notify(error.message, "bad"); return; }
    await loadStock(storeId);
    notify(`${items.length} IMEI berhasil dimuat ke stok toko.`, "good");
  }

  async function startSession() {
    if (!supabase || !storeId) return;
    setBusy(true);
    const { data, error } = await supabase.from("opname_sessions").insert({
      store_id: storeId,
      name: sessionName.trim() || "Stock Opname",
      created_by: session.user.id,
      total_expected: stock.length,
      status: "active"
    }).select("*").single();
    setBusy(false);
    if (error) { notify(error.message, "bad"); return; }
    setDuplicates(0);
    setStock(rows => rows.map(row => ({ ...row, found: false, method: "", time: "" })));
    setActiveSession(data as SessionRow);
    notify(`Sesi opname ${stores.find(s => s.id === storeId)?.name || storeId} dimulai.`, "good");
  }

  async function finishSession() {
    if (!supabase || !activeSession) return;
    setBusy(true);
    const { error } = await supabase.from("opname_sessions").update({
      ended_at: new Date().toISOString(),
      status: "closed",
      total_expected: stock.length,
      total_found: foundCount
    }).eq("id", activeSession.id);
    setBusy(false);
    if (error) { notify(error.message, "bad"); return; }
    await stopCamera();
    setActiveSession(null);
    await loadHistory(storeId);
    notify("Sesi opname disimpan dan ditutup.", "good");
  }

  async function recordScan(raw: string, method: string) {
    const code = normalizeImei(raw);
    if (!activeSession) { notify("Mulai sesi opname terlebih dahulu.", "bad"); return; }
    if (!/^[0-9A-Za-z]{8,20}$/.test(code)) { notify("Format IMEI tidak valid.", "bad"); return; }
    const row = stock.find(item => item.imei === code);
    if (!row) {
      const { error } = await supabase!.from("scan_events").insert({
        session_id: activeSession.id, store_id: storeId, imei: code,
        result: "unlisted", method, scanned_by: session.user.id
      });
      if (error) { notify(`IMEI tidak terdaftar; gagal menyimpan log: ${error.message}`, "bad"); return; }
      notify(`IMEI ${code} tidak terdaftar dalam stok toko.`, "bad");
      return;
    }
    if (row.found) {
      setDuplicates(value => value + 1);
      const { error } = await supabase!.from("scan_events").insert({
        session_id: activeSession.id, store_id: storeId, imei: code,
        result: "duplicate", method, scanned_by: session.user.id
      });
      if (error) { notify(`Duplikat terdeteksi; gagal menyimpan log: ${error.message}`, "bad"); return; }
      notify(`IMEI ${code} sudah pernah dihitung.`, "bad");
      return;
    }
    const time = new Date().toISOString();
    const { error: eventError } = await supabase!.from("scan_events").insert({
      session_id: activeSession.id, store_id: storeId, imei: code,
      result: "found", method, scanned_by: session.user.id
    });
    if (eventError) { notify(`Gagal menyimpan log scan: ${eventError.message}`, "bad"); return; }
    const { error: scanError } = await supabase!.from("imei_scans").upsert({
      imei: code, store_id: storeId, brand: row.brand === "-" ? null : row.brand,
      device_type: row.type === "-" ? null : row.type, scanned_by: session.user.id,
      session_id: activeSession.id, scanned_at: time
    }, { onConflict: "store_id,imei" });
    if (scanError) { notify(`Scan tercatat pada sesi tetapi gagal memperbarui riwayat IMEI: ${scanError.message}`, "bad"); return; }
    setStock(rows => rows.map(item => item.imei === code ? { ...item, found: true, method, time } : item));
    notify(`IMEI ${code} berhasil dihitung.`, "good");
  }

  async function startCamera() {
    if (!activeSession) { notify("Mulai sesi opname terlebih dahulu.", "bad"); return; }
    try {
      const scanner = new Html5Qrcode("reader");
      scannerRef.current = scanner;
      await scanner.start(
        { facingMode: "environment" },
        { fps: 12, qrbox: { width: 280, height: 170 } },
        decoded => recordScan(decoded, "Kamera"),
        () => {}
      );
      notify("Kamera aktif. Arahkan barcode IMEI ke bingkai.", "neutral");
    } catch {
      notify("Kamera gagal dibuka. Izinkan akses kamera dan gunakan HTTPS.", "bad");
    }
  }

  async function stopCamera() {
    if (scannerRef.current?.isScanning) {
      await scannerRef.current.stop();
      scannerRef.current.clear();
      scannerRef.current = null;
    }
  }

  function exportResult() {
    exportCsv("hasil-opname.csv", stock.map(row => ({
      Store: stores.find(s => s.id === storeId)?.name || storeId,
      IMEI: row.imei, Brand: row.brand, Tipe: row.type,
      Status: row.found ? "Ditemukan" : "Belum ditemukan",
      Metode: row.method || "-", Waktu_Scan: row.time || "-"
    })));
  }

  function exportRecap() {
    const groups = new Map<string, { Brand: string; Tipe: string; Total: number; Ditemukan: number }>();
    stock.forEach(row => {
      const key = `${row.brand}||${row.type}`;
      const group = groups.get(key) || { Brand: row.brand, Tipe: row.type, Total: 0, Ditemukan: 0 };
      group.Total++; if (row.found) group.Ditemukan++;
      groups.set(key, group);
    });
    exportCsv("rekap-brand-tipe.csv", [...groups.values()].map(row => ({
      ...row, Belum: row.Total - row.Ditemukan,
      Progress: `${Math.round(row.Ditemukan / row.Total * 100)}%`
    })));
  }

  if (!hasSupabaseConfig) return (
    <main className="setup"><section className="card setup-card">
      <h1>Konfigurasi Supabase diperlukan</h1>
      <p>Buat file <code>.env</code> dari <code>.env.example</code>, lalu isi URL dan anon key Supabase.</p>
      <pre>VITE_SUPABASE_URL=...{"\n"}VITE_SUPABASE_ANON_KEY=...</pre>
    </section></main>
  );

  if (!session) return (
    <main className="auth-page"><section className="auth-card">
      <div className="brand-mark"><PackageSearch size={28} /></div>
      <h1>Stock Opname IMEI</h1>
      <p className="muted">Masuk untuk memulai rekonsiliasi stok.</p>
      <form onSubmit={signIn}>
        <label>Email<input type="email" value={email} onChange={event => setEmail(event.target.value)} required /></label>
        <label>Password<input type="password" value={password} onChange={event => setPassword(event.target.value)} required /></label>
        <button className="btn primary" disabled={busy}>Masuk</button>
      </form>
      {message.text !== "Siap digunakan." && <div className={`status ${message.type}`}>{message.text}</div>}
    </section></main>
  );

  return (
    <>
      <header className="topbar">
        <div className="brand"><div className="brand-mark small-mark"><PackageSearch size={20} /></div><div><strong>STOCK OPNAME IMEI</strong><span>Multi-store inventory control</span></div></div>
        <div className="user-menu"><UserRound size={16} /><span>{profile?.full_name || session.user.email}</span><button className="icon-btn" title="Keluar" onClick={signOut}><LogOut size={17} /></button></div>
      </header>
      <main className="app-shell">
        <div className="page-title"><div><h1>Stock Opname</h1><p>Scan, rekonsiliasi, dan simpan hasil per toko.</p></div>
          <div className="role-chip">{profile?.role || "staff"}</div></div>

        <section className="card">
          <h2><Upload size={17} /> 1. Daftar stok sistem</h2>
          <div className="row">
            <div className="field"><label>Toko</label><select value={storeId} onChange={event => setStoreId(event.target.value)} disabled={!!activeSession}>
              {stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}
            </select></div>
            <div className="field wide"><label>Upload CSV <span>(IMEI, Brand, Tipe)</span></label><input type="file" accept=".csv,text/csv" onChange={event => event.target.files?.[0] && importCsv(event.target.files[0])} disabled={!!activeSession || busy} /></div>
          </div>
          <p className="hint">Gunakan header IMEI, Brand, dan Tipe. Baris yang memiliki IMEI sama akan digabung.</p>
        </section>

        <section className="card">
          <h2><Store size={17} /> 2. Sesi opname</h2>
          <div className="row">
            <div className="field wide"><label>Nama sesi</label><input value={sessionName} onChange={event => setSessionName(event.target.value)} placeholder="Contoh: Opname akhir bulan" disabled={!!activeSession} /></div>
            {!activeSession
              ? <button className="btn primary" onClick={startSession} disabled={!storeId || !stock.length || busy}>Mulai sesi</button>
              : <button className="btn danger" onClick={finishSession} disabled={busy}>Simpan & tutup sesi</button>}
          </div>
          <p className="session-state">{activeSession ? `Sesi aktif: ${activeSession.name}` : "Belum ada sesi aktif."}</p>
        </section>

        <div className="stats">
          <div className="stat"><span>Total stok</span><b>{stock.length}</b></div>
          <div className="stat"><span>Ditemukan</span><b>{foundCount}</b></div>
          <div className="stat"><span>Belum</span><b>{stock.length - foundCount}</b></div>
          <div className="stat"><span>Duplikat</span><b>{duplicates}</b></div>
          <div className="stat"><span>Progress</span><b>{progress}%</b><div className="progress"><div style={{ width: `${progress}%` }} /></div></div>
        </div>

        <div className="grid">
          <section className="card">
            <h2><ScanLine size={17} /> 3. Scan IMEI</h2>
            <div className="row">
              <button className="btn primary" onClick={startCamera} disabled={!activeSession}><Camera size={16} /> Kamera HP</button>
              <button className="btn alt" onClick={stopCamera}>Matikan kamera</button>
            </div>
            <div id="reader" />
            <div className={`status ${message.type}`}>{message.text}</div>
            <label className="manual-label">Input manual / scanner USB</label>
            <div className="row">
              <div className="field wide"><input ref={inputRef} value={imei} onChange={event => setImei(event.target.value)}
                onKeyDown={event => { if (event.key === "Enter") { recordScan(imei, "Manual / USB"); setImei(""); } }}
                placeholder="Ketik atau scan IMEI" disabled={!activeSession} /></div>
              <button className="btn primary" onClick={() => { recordScan(imei, "Manual / USB"); setImei(""); }} disabled={!activeSession}>Cek IMEI</button>
            </div>
            <p className="hint">IMEI ganda dan IMEI yang tidak ada dalam daftar stok akan ditandai sebagai selisih.</p>
          </section>

          <section className="card">
            <div className="section-head"><h2>4. Daftar IMEI</h2><button className="btn alt" onClick={exportResult} disabled={!stock.length}><Download size={15} /> Hasil CSV</button></div>
            <div className="row filter-row">
              <select value={filter} onChange={event => setFilter(event.target.value)}><option value="all">Semua</option><option value="found">Ditemukan</option><option value="missing">Belum ditemukan</option></select>
              <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Cari IMEI / brand / tipe" />
              <button className="btn alt" onClick={exportRecap} disabled={!stock.length}><Download size={15} /> Rekap</button>
            </div>
            <div className="table-wrap"><table><thead><tr><th>IMEI</th><th>Brand</th><th>Tipe</th><th>Status</th></tr></thead>
              <tbody>{filteredStock.map(row => <tr key={row.imei}><td className="mono"><strong>{row.imei}</strong></td><td>{row.brand}</td><td>{row.type}</td>
                <td><span className={`pill ${row.found ? "ok" : "missing"}`}>{row.found ? <><Check size={12} /> Ditemukan</> : <><XCircle size={12} /> Belum</>}</span></td></tr>)}
                {!filteredStock.length && <tr><td colSpan={4} className="empty">Tidak ada data.</td></tr>}
              </tbody></table></div>
          </section>
        </div>

        <section className="card">
          <h2>Riwayat sesi toko</h2>
          <div className="table-wrap"><table><thead><tr><th>Tanggal</th><th>Nama sesi</th><th>Status</th><th>Selesai</th></tr></thead>
            <tbody>{history.map(row => <tr key={row.id}><td>{new Date(row.started_at).toLocaleString("id-ID")}</td><td>{row.name}</td><td>{row.status}</td><td>{row.ended_at ? new Date(row.ended_at).toLocaleString("id-ID") : "-"}</td></tr>)}
              {!history.length && <tr><td colSpan={4} className="empty">Belum ada riwayat.</td></tr>}
            </tbody></table></div>
        </section>
      </main>
    </>
  );
}
