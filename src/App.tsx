import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Session as AuthSession } from "@supabase/supabase-js";
import { strToU8, zipSync } from "fflate";
import { Html5Qrcode, Html5QrcodeSupportedFormats } from "html5-qrcode";
import { jsPDF } from "jspdf";
import {
  Camera, Check, ChevronDown, ChevronUp, Download, KeyRound, LogOut,
  PackageSearch, ScanLine, Store, Trash2, Upload, UserRound, XCircle
} from "lucide-react";
import { hasSupabaseConfig, isPasswordSetupRedirect, supabase } from "./lib/supabase";
import { parseAccountTemplate } from "./lib/accountImport";
import { isOpnameComplete } from "./lib/opnameCompletion";
import { fetchAllPages } from "./lib/paginatedQuery";
import {
  buildOpnameMinutesSheet, buildStockResultAndRecapSheets, excludeDuplicateScanEvents, formatOpnameDate
} from "./lib/stockExport";
import { isAdminStoreName } from "./lib/storeName";
import {
  buildStoreOverviewTrend, buildStoreOverviewWeeklyReports, excludeAdminStore, isStoreOverviewIncomplete,
  prioritizeIncompleteStores, storeOverviewStatusLabel, summarizeStoreOverviewHistory,
  type StoreOverviewHistoryRow, type StoreOverviewRow
} from "./lib/storeOverview";
import {
  hasImeiMasterHeaders, hasNonImeiMasterHeaders, imeiMatchKey, normalizeImei,
  parseDelimitedText, parseImeiMaster, parseNonImeiMaster,
  type ImeiImportItem, type NonImeiImportItem
} from "./lib/stockImport";

type UserRole = "super_admin" | "tsh" | "store_leader" | "staff";
type Profile = { id: string; full_name: string | null; email: string | null; role: UserRole; store_id: string | null; must_change_password: boolean };
type AccountImportFailure = { row_number: number; email?: string; message: string };
type StoreRow = { id: string; name: string };
type StockRow = { imei: string; brand: string; type: string; found: boolean; method: string; time: string };
type NonImeiStockRow = {
  material: string;
  description: string;
  expected_quantity: number;
  counted_quantity: number | null;
  counted_by_name: string | null;
  counted_at: string | null;
};
type SessionRow = {
  id: string;
  name: string;
  store_id: string;
  created_by: string;
  started_at: string;
  ended_at: string | null;
  status: "active" | "closed";
  total_expected: number;
  total_found: number;
  uncounted_non_imei?: number;
  missing_non_imei?: number;
};

type UploadedFileRow = {
  id: string;
  store_id: string;
  file_name: string;
  object_path: string;
  file_size: number;
  uploaded_at: string;
  retention_policy: "manual" | "one_month";
  expires_at: string | null;
};
type ScanEvent = { id: string; imei: string; result: "found" | "duplicate" | "unlisted"; method: string | null; scanned_at: string; scanned_by_name: string | null };
type OnlineUser = { user_id: string; full_name: string | null; email: string | null; role: UserRole; store_name: string | null; session_name: string | null; last_seen: string; is_doing_opname: boolean };
const normalizeSheetName = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]/g, "");

function formatMonthLabel(monthKey: string) {
  const [year, month] = monthKey.split("-").map(Number);
  return new Intl.DateTimeFormat("id-ID", {
    month: "long",
    year: "numeric",
    timeZone: "UTC"
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function formatWeekRange(weekStart: string, weekEnd: string) {
  const formatter = new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    timeZone: "UTC"
  });
  return `${formatter.format(new Date(`${weekStart}T12:00:00Z`))} – ${formatter.format(new Date(`${weekEnd}T12:00:00Z`))}`;
}

function escapeXml(value: string) {
  return value.replace(/[<>&"']/g, character => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;"
  })[character] || character);
}

function columnName(index: number) {
  let number = index + 1;
  let name = "";
  while (number > 0) {
    const remainder = (number - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    number = Math.floor((number - 1) / 26);
  }
  return name;
}

type WorkbookSheet = {
  name: string;
  rows: Array<Array<string | number>>;
  thickBox?: boolean;
  centerFirstRow?: boolean;
  columnWidths?: number[];
  rowHeights?: Record<number, number>;
  mergeCells?: string[];
  cellStyles?: Record<string, number>;
  cellBorders?: Record<string, number>;
  printLandscape?: boolean;
  hideGridlines?: boolean;
  logoImage?: Uint8Array;
};

function createWorkbook(sheets: WorkbookSheet[]) {
  const imageSheets = sheets
    .map((sheet, index) => ({ sheet, index }))
    .filter(({ sheet }) => sheet.logoImage);
  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    ...(imageSheets.length ? ['<Default Extension="png" ContentType="image/png"/>'] : []),
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    ...sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`),
    ...imageSheets.map(({ index }) => `<Override PartName="/xl/drawings/drawing${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`),
    '</Types>'
  ].join("");
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((sheet, index) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`;
  const workbookRelations = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const baseCellStyles = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(borderId => `<xf numFmtId="0" fontId="0" fillId="0" borderId="${borderId}" xfId="0" applyBorder="1"/>`),
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="5" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
    '<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>',
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="4" fillId="0" borderId="10" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="4" fillId="0" borderId="9" xfId="0" applyBorder="1"/>'
  ];
  const borderVariantIds = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];
  const borderVariantStyles = baseCellStyles.flatMap(style => borderVariantIds.map(borderId => {
    const withBorder = style.includes('applyBorder="')
      ? style.replace(/applyBorder="[^"]+"/, 'applyBorder="1"')
      : style.replace("<xf ", '<xf applyBorder="1" ');
    return withBorder.replace(/borderId="\d+"/, `borderId="${borderId}"`);
  }));
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
    <fonts count="5">
      <font><sz val="11"/><name val="Calibri"/></font>
      <font><b/><sz val="12"/><name val="Calibri"/></font>
      <font><b/><sz val="14"/><color rgb="FF141F35"/><name val="Calibri"/></font>
      <font><b/><sz val="11"/><color rgb="FF141F35"/><name val="Calibri"/></font>
      <font><sz val="11"/><color rgb="FF141F35"/><name val="Calibri"/></font>
    </fonts>
    <fills count="1"><fill><patternFill patternType="none"/></fill></fills>
    <borders count="23">
      <border/>
      <border><left/><right/><top style="thick"><color auto="1"/></top><bottom/></border>
      <border><left/><right style="thick"><color auto="1"/></right><top/><bottom/></border>
      <border><left/><right/><top/><bottom style="thick"><color auto="1"/></bottom></border>
      <border><left style="thick"><color auto="1"/></left><right/><top/><bottom/></border>
      <border><left style="thick"><color auto="1"/></left><right/><top style="thick"><color auto="1"/></top><bottom/></border>
      <border><left/><right style="thick"><color auto="1"/></right><top style="thick"><color auto="1"/></top><bottom/></border>
      <border><left style="thick"><color auto="1"/></left><right/><top/><bottom style="thick"><color auto="1"/></bottom></border>
      <border><left/><right style="thick"><color auto="1"/></right><top/><bottom style="thick"><color auto="1"/></bottom></border>
      <border><left/><right/><top/><bottom style="thin"><color rgb="FFDB1F2D"/></bottom></border>
      <border><left/><right/><top/><bottom style="thin"><color rgb="FF141F35"/></bottom></border>
      <border><left style="thick"><color rgb="FF141F35"/></left><right/><top/><bottom/></border>
      <border><left/><right style="thick"><color rgb="FF141F35"/></right><top/><bottom/></border>
      <border><left/><right/><top style="thick"><color rgb="FF141F35"/></top><bottom/></border>
      <border><left/><right/><top/><bottom style="thick"><color rgb="FF141F35"/></bottom></border>
      <border><left style="thick"><color rgb="FF141F35"/></left><right/><top style="thick"><color rgb="FF141F35"/></top><bottom/></border>
      <border><left/><right style="thick"><color rgb="FF141F35"/></right><top style="thick"><color rgb="FF141F35"/></top><bottom/></border>
      <border><left style="thick"><color rgb="FF141F35"/></left><right/><top/><bottom style="thick"><color rgb="FF141F35"/></bottom></border>
      <border><left/><right style="thick"><color rgb="FF141F35"/></right><top/><bottom style="thick"><color rgb="FF141F35"/></bottom></border>
      <border><left style="thin"><color rgb="FF141F35"/></left><right/><top/><bottom style="thin"><color rgb="FF141F35"/></bottom></border>
      <border><left/><right style="thin"><color rgb="FF141F35"/></right><top/><bottom style="thin"><color rgb="FF141F35"/></bottom></border>
      <border><left style="thin"><color rgb="FF141F35"/></left><right/><top/><bottom style="thin"><color rgb="FFDB1F2D"/></bottom></border>
      <border><left/><right style="thin"><color rgb="FF141F35"/></right><top/><bottom style="thin"><color rgb="FFDB1F2D"/></bottom></border>
    </borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="${baseCellStyles.length + borderVariantStyles.length}">${baseCellStyles.join("")}${borderVariantStyles.join("")}</cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  </styleSheet>`;
  const worksheetFiles = sheets.flatMap((sheet, sheetIndex) => {
    const columnCount = Math.max(0, ...sheet.rows.map(row => row.length));
    const columns = sheet.columnWidths?.length
      ? `<cols>${sheet.columnWidths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join("")}</cols>`
      : "";
    const rows = sheet.rows.map((row, rowIndex) => {
      const cells = Array.from({ length: sheet.thickBox ? columnCount : row.length }, (_, columnIndex) => {
        const value = row[columnIndex] ?? "";
        const address = `${columnName(columnIndex)}${rowIndex + 1}`;
        let styleId = 0;
        if (sheet.thickBox) {
          const top = rowIndex === 0;
          const bottom = rowIndex === sheet.rows.length - 1;
          const left = columnIndex === 0;
          const right = columnIndex === columnCount - 1;
          styleId = top && left ? 5 : top && right ? 6 : bottom && left ? 7 : bottom && right ? 8 : top ? 1 : right ? 2 : bottom ? 3 : left ? 4 : 0;
        }
        if (sheet.centerFirstRow && rowIndex === 0 && columnIndex === 0) styleId = 9;
        if (sheet.cellStyles?.[address] !== undefined) styleId = sheet.cellStyles[address];
        const borderId = sheet.cellBorders?.[address];
        if (borderId !== undefined) {
          styleId = baseCellStyles.length + styleId * borderVariantIds.length + borderId - 11;
        }
        const style = styleId ? ` s="${styleId}"` : "";
        if (typeof value === "number") return `<c r="${address}"${style}><v>${value}</v></c>`;
        if (value === "") return `<c r="${address}"${style}/>`;
        return `<c r="${address}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
      }).join("");
      const height = sheet.rowHeights?.[rowIndex + 1];
      return `<row r="${rowIndex + 1}"${height ? ` ht="${height}" customHeight="1"` : ""}>${cells}</row>`;
    }).join("");
    const mergeRanges = sheet.mergeCells || (sheet.centerFirstRow && columnCount > 1
      ? [`A1:${columnName(columnCount - 1)}1`]
      : []);
    const mergeCells = mergeRanges.length
      ? `<mergeCells count="${mergeRanges.length}">${mergeRanges.map(range => `<mergeCell ref="${range}"/>`).join("")}</mergeCells>`
      : "";
    const sheetProperties = sheet.printLandscape ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : "";
    const sheetViews = sheet.hideGridlines ? '<sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews>' : "";
    const printSettings = sheet.printLandscape
      ? '<pageMargins left="0.25" right="0.25" top="0.35" bottom="0.35" header="0.15" footer="0.15"/>'
        + '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="1"/>'
      : "";
    const drawingTag = sheet.logoImage ? '<drawing r:id="rId1"/>' : "";
    const worksheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${sheetProperties}${sheetViews}${columns}<sheetData>${rows}</sheetData>${mergeCells}${printSettings}${drawingTag}</worksheet>`;
    const entries: Array<[string, Uint8Array]> = [[`xl/worksheets/sheet${sheetIndex + 1}.xml`, strToU8(worksheet)]];
    if (sheet.logoImage) {
      const drawing = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>19050</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>19050</xdr:rowOff></xdr:from><xdr:ext cx="400050" cy="381000"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="Erajaya Logo"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="400050" cy="381000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`;
      const worksheetRelations = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${sheetIndex + 1}.xml"/></Relationships>`;
      const drawingRelations = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/erajaya-logo-${sheetIndex + 1}.png"/></Relationships>`;
      entries.push([`xl/worksheets/_rels/sheet${sheetIndex + 1}.xml.rels`, strToU8(worksheetRelations)]);
      entries.push([`xl/drawings/drawing${sheetIndex + 1}.xml`, strToU8(drawing)]);
      entries.push([`xl/drawings/_rels/drawing${sheetIndex + 1}.xml.rels`, strToU8(drawingRelations)]);
      entries.push([`xl/media/erajaya-logo-${sheetIndex + 1}.png`, sheet.logoImage]);
    }
    return entries;
  });
  const files = {
    "[Content_Types].xml": strToU8(contentTypes),
    "_rels/.rels": strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    "xl/workbook.xml": strToU8(workbook),
    "xl/_rels/workbook.xml.rels": strToU8(workbookRelations),
    "xl/styles.xml": strToU8(styles),
    ...Object.fromEntries(worksheetFiles)
  };
  return zipSync(files, { level: 6 });
}

function downloadWorkbook(filename: string, sheets: WorkbookSheet[]) {
  const workbook = createWorkbook(sheets);
  const blob = new Blob([workbook], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function downloadAccountTemplate() {
  downloadWorkbook("Template_Akun.xlsx", [{
    name: "DAFTAR AKUN",
    rows: [["NAMA", "EMAIL", "PASSWORD DEFAULT", "CODE_STORE", "STORE_NAME", "ROLE"]]
  }]);
}

function downloadStoreLeaderTemplate() {
  downloadWorkbook("Template_Store_Leader.xlsx", [{
    name: "DAFTAR AKUN",
    rows: [
      ["NAMA", "EMAIL", "PASSWORD DEFAULT", "CODE_STORE", "STORE_NAME", "ROLE"],
      ["", "", "", "", "", "STORE_LEADER"]
    ]
  }]);
}

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [stores, setStores] = useState<StoreRow[]>([]);
  const [masterStockStoreIds, setMasterStockStoreIds] = useState<Set<string>>(new Set());
  const [masterStockStoresLoading, setMasterStockStoresLoading] = useState(false);
  const [masterStockStoresError, setMasterStockStoresError] = useState<string | null>(null);
  const [masterStockActionMessage, setMasterStockActionMessage] = useState<{ text: string; type: string } | null>(null);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [storeId, setStoreId] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [needsPasswordSetup, setNeedsPasswordSetup] = useState(isPasswordSetupRedirect);
  const [forgotPassword, setForgotPassword] = useState(false);
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [invitePassword, setInvitePassword] = useState("");
  const [invitePasswordConfirm, setInvitePasswordConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ text: "Siap digunakan.", type: "neutral" });
  const [stock, setStock] = useState<StockRow[]>([]);
  const [nonImeiStock, setNonImeiStock] = useState<NonImeiStockRow[]>([]);
  const [nonImeiDrafts, setNonImeiDrafts] = useState<Record<string, string>>({});
  const [nonImeiSectionCollapsed, setNonImeiSectionCollapsed] = useState(false);
  const [activeSession, setActiveSession] = useState<SessionRow | null>(null);
  const [sessionName, setSessionName] = useState("");
  const [imei, setImei] = useState("");
  const [duplicates, setDuplicates] = useState(0);
  const [filter, setFilter] = useState("found");
  const [scanEventFilter, setScanEventFilter] = useState<"all" | "duplicate">("all");
  const [search, setSearch] = useState("");
  const [history, setHistory] = useState<SessionRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyReady, setHistoryReady] = useState(false);
  const [adminSessionHistory, setAdminSessionHistory] = useState<SessionRow[]>([]);
  const [selectedHistoryAccountId, setSelectedHistoryAccountId] = useState<string | null>(null);
  const [selectedAccountSessions, setSelectedAccountSessions] = useState<SessionRow[]>([]);
  const [selectedAccountUploads, setSelectedAccountUploads] = useState<UploadedFileRow[]>([]);
  const [accountHistoryLoading, setAccountHistoryLoading] = useState(false);
  const [scanEvents, setScanEvents] = useState<ScanEvent[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<OnlineUser[]>([]);
  const [storeOverview, setStoreOverview] = useState<StoreOverviewRow[]>([]);
  const [storeOverviewHistory, setStoreOverviewHistory] = useState<StoreOverviewHistoryRow[]>([]);
  const [storeOverviewHistoryLoading, setStoreOverviewHistoryLoading] = useState(false);
  const [storeOverviewHistoryError, setStoreOverviewHistoryError] = useState<string | null>(null);
  const [tshHistorySearch, setTshHistorySearch] = useState("");
  const [tshHistoryStatus, setTshHistoryStatus] = useState<"all" | "active" | "closed">("all");
  const [tshReportMonth, setTshReportMonth] = useState("");
  const [exportSessionId, setExportSessionId] = useState("");
  const [minutesWitness, setMinutesWitness] = useState("");
  const [minutesNotes, setMinutesNotes] = useState("");
  const [newStoreId, setNewStoreId] = useState("");
  const [newStoreName, setNewStoreName] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteStoreId, setInviteStoreId] = useState("");
  const [inviteRole, setInviteRole] = useState<"tsh" | "store_leader" | "staff">("staff");
  const [accountImportFailures, setAccountImportFailures] = useState<AccountImportFailure[]>([]);
  const scanEventIds = useRef(new Set<string>());
  const playedScanIds = useRef(new Set<string>());
  const audioContext = useRef<AudioContext | null>(null);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const recentCameraScans = useRef(new Map<string, number>());
  const inputRef = useRef<HTMLInputElement>(null);
  const accountHistoryRequest = useRef(0);

  const notify = (text: string, type = "neutral") => setMessage({ text, type });

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getSession().then(({ data, error }) => {
      if (error) notify(`Gagal memeriksa sesi login: ${error.message}`, "bad");
      setSession(data.session);
    });
    const { data } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (event === "PASSWORD_RECOVERY") setNeedsPasswordSetup(true);
      setSession(nextSession);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!supabase) return;
    const client = supabase;
    if (!session) {
      setProfile(null);
      setProfiles([]);
      setStores([]);
      setMasterStockStoreIds(new Set());
      setMasterStockStoresError(null);
      setStoreOverview([]);
      setStoreOverviewHistory([]);
      setStoreOverviewHistoryError(null);
      setStoreId("");
      setActiveSession(null);
      setStock([]);
      setNonImeiStock([]);
      setNonImeiDrafts({});
      return;
    }
    (async () => {
      const { data: profileData, error } = await client
        .from("profiles").select("id,full_name,email,role,store_id,must_change_password").eq("id", session.user.id).maybeSingle();
      if (error) { notify(error.message, "bad"); return; }
      if (!profileData) { notify("Profil akun belum tersedia. Hubungi administrator.", "bad"); return; }
      setProfile(profileData as Profile);
      setNeedsPasswordSetup(Boolean(profileData.must_change_password) || isPasswordSetupRedirect);
      if (profileData.role === "tsh") {
        setStores([]);
        setStoreId("");
        return;
      }
      const { data: storeData, error: storeError } = await fetchAllPages(async (from, to) => await client
        .from("stores").select("id,name").order("name").order("id").range(from, to));
      if (storeError) { notify(`Gagal memuat daftar toko: ${storeError.message}`, "bad"); return; }
      const availableStores = ((storeData ?? []) as StoreRow[]).filter(store => !isAdminStoreName(store.name));
      setStores(availableStores);
      if (profileData.store_id && availableStores.some(store => store.id === profileData.store_id)) {
        setStoreId(profileData.store_id);
      } else if (profileData.role === "super_admin") {
        setStoreId("");
      } else {
        setStoreId("");
      }
    })();
  }, [session]);

  const loadStock = async (selectedStore = storeId, selectedSessionId?: string) => {
    if (!supabase || !selectedStore) return;
    const pageSize = 1000;
    const data: Array<{ imei: string; brand: string | null; device_type: string | null }> = [];
    for (let offset = 0; ; offset += pageSize) {
      const result = selectedSessionId
        ? await supabase.from("session_stock_items").select("imei,brand,device_type")
          .eq("store_id", selectedStore).eq("session_id", selectedSessionId).order("imei").range(offset, offset + pageSize - 1)
        : await supabase.from("stock_items").select("imei,brand,device_type")
          .eq("store_id", selectedStore).order("imei").range(offset, offset + pageSize - 1);
      if (result.error) { notify(result.error.message, "bad"); return; }
      const page = result.data ?? [];
      data.push(...page);
      if (page.length < pageSize) break;
    }
    setStock(data.map(row => ({
      imei: normalizeImei(row.imei), brand: row.brand || "-", type: row.device_type || "-",
      found: false, method: "", time: ""
    })));
  };

  const loadNonImeiStock = async (selectedStore = storeId, selectedSessionId?: string) => {
    if (!supabase || !selectedStore) return;
    const pageSize = 1000;
    const data: Array<{
      material: string;
      description: string | null;
      expected_quantity: number;
      counted_quantity?: number | null;
      counted_by_name?: string | null;
      counted_at?: string | null;
    }> = [];
    for (let offset = 0; ; offset += pageSize) {
      const result = selectedSessionId
        ? await supabase.from("session_non_imei_stock_items")
          .select("material,description,expected_quantity,counted_quantity,counted_by_name,counted_at")
          .eq("store_id", selectedStore).eq("session_id", selectedSessionId).order("material").range(offset, offset + pageSize - 1)
        : await supabase.from("non_imei_stock_items")
          .select("material,description,expected_quantity")
          .eq("store_id", selectedStore).order("material").range(offset, offset + pageSize - 1);
      if (result.error) { notify(`Gagal memuat master data non-IMEI: ${result.error.message}`, "bad"); return; }
      const page = result.data ?? [];
      data.push(...page);
      if (page.length < pageSize) break;
    }
    setNonImeiStock(data.map(row => ({
      material: row.material,
      description: row.description || "-",
      expected_quantity: Number(row.expected_quantity),
      counted_quantity: "counted_quantity" in row && row.counted_quantity !== null
        ? Number(row.counted_quantity)
        : null,
      counted_by_name: "counted_by_name" in row && typeof row.counted_by_name === "string" ? row.counted_by_name : null,
      counted_at: "counted_at" in row && typeof row.counted_at === "string" ? row.counted_at : null
    })));
    setNonImeiDrafts({});
  };

  async function deleteStoreStock() {
    if (!supabase || !storeId || profile?.role !== "store_leader") return;
    if (activeSession) {
      notify("Tutup sesi opname aktif sebelum menghapus master stok.", "bad");
      return;
    }
    if (historyLoading || !historyReady || history.some(row => !isOpnameComplete(row))) {
      notify("Selesaikan semua opname sebelumnya hingga 100% sebelum menghapus master stok.", "bad");
      return;
    }
    if (!window.confirm(`Hapus seluruh master stok IMEI dan non-IMEI untuk toko ini? Riwayat sesi tetap tersimpan.`)) return;

    setBusy(true);
    const { error } = await supabase.rpc("clear_opname_stock", { p_store_id: storeId });
    setBusy(false);
    if (error) { notify(`Gagal menghapus master stok: ${error.message}`, "bad"); return; }
    setStock([]);
    setNonImeiStock([]);
    setNonImeiDrafts({});
    notify("Master stok toko berhasil dihapus. Riwayat sesi tetap tersimpan.", "good");
  }

  async function deleteStoreMasterStockAsAdmin(store: StoreRow) {
    if (!supabase || profile?.role !== "super_admin") return;
    const client = supabase;
    if (!window.confirm(
      `Hapus seluruh master stok IMEI dan non-IMEI untuk ${store.name} (${store.id})? Semua sesi opname, hasil scan, riwayat sesi, dan file arsip unggahan akan dihapus permanen, termasuk opname yang belum selesai.`
    )) return;
    setMasterStockActionMessage(null);
    setBusy(true);
    try {
      const { data: uploadRows, error: uploadQueryError } = await fetchAllPages(async (from, to) => await client
        .from("opname_uploads").select("object_path").eq("store_id", store.id)
        .order("uploaded_at").order("id").range(from, to));
      if (uploadQueryError) {
        setMasterStockActionMessage({
          text: `Gagal memuat arsip unggahan ${store.name}: ${uploadQueryError.message}. Data stok dan sesi belum dihapus.`,
          type: "bad"
        });
        return;
      }

      const uploadPaths = (uploadRows ?? []).map(row => row.object_path);
      for (let start = 0; start < uploadPaths.length; start += 100) {
        const { error: storageError } = await client.storage.from("opname-uploads")
          .remove(uploadPaths.slice(start, start + 100));
        if (storageError) {
          setMasterStockActionMessage({
            text: `Gagal menghapus arsip unggahan ${store.name}: ${storageError.message}. Sebagian file mungkin sudah terhapus; master stok dan sesi belum dihapus.`,
            type: "bad"
          });
          return;
        }
      }

      const { error } = await client.rpc("clear_opname_stock", { p_store_id: store.id });
      if (error) {
        setMasterStockActionMessage({
          text: `Arsip unggahan ${store.name} sudah dihapus, tetapi master stok dan sesi gagal dihapus: ${error.message}. Pastikan migrasi super-admin-clear-store-history sudah dijalankan.`,
          type: "bad"
        });
        return;
      }

      const remainingChecks = await Promise.all([
        client.from("stock_items").select("store_id").eq("store_id", store.id).limit(1).maybeSingle(),
        client.from("non_imei_stock_items").select("store_id").eq("store_id", store.id).limit(1).maybeSingle(),
        client.from("opname_sessions").select("store_id").eq("store_id", store.id).limit(1).maybeSingle(),
        client.from("opname_uploads").select("store_id").eq("store_id", store.id).limit(1).maybeSingle()
      ]);
      const failedCheck = remainingChecks.find(result => result.error);
      if (failedCheck?.error) {
        setMasterStockActionMessage({
          text: `RPC selesai, tetapi sisa data ${store.name} tidak dapat diverifikasi: ${failedCheck.error.message}. Tekan Perbarui untuk memeriksa ulang.`,
          type: "bad"
        });
        return;
      }
      setMasterStockStoresError(null);
      const remainingLabels = ["master IMEI", "master non-IMEI", "sesi/hasil scan", "arsip unggahan"];
      const remainingData = remainingChecks.flatMap((result, index) => result.data ? [remainingLabels[index]] : []);
      if (remainingData.length) {
        setMasterStockStoreIds(current => new Set(current).add(store.id));
        setMasterStockActionMessage({
          text: `Penghapusan ${store.name} belum tuntas; masih ada ${remainingData.join(", ")}. Pastikan migrasi super-admin-clear-store-history sudah dijalankan, lalu coba lagi.`,
          type: "bad"
        });
        return;
      }

      setAdminSessionHistory(rows => rows.filter(row => row.store_id !== store.id));
      setSelectedAccountSessions(rows => rows.filter(row => row.store_id !== store.id));
      setSelectedAccountUploads(rows => rows.filter(row => row.store_id !== store.id));
      setMasterStockStoreIds(current => {
        const next = new Set(current);
        next.delete(store.id);
        return next;
      });
      setMasterStockActionMessage({
        text: `Master stok, sesi opname, hasil scan, dan arsip unggahan toko ${store.name} berhasil dihapus.`,
        type: "good"
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "kesalahan tidak diketahui";
      setMasterStockActionMessage({
        text: `Penghapusan toko ${store.name} gagal: ${detail}. Periksa kembali data toko sebelum mencoba lagi.`,
        type: "bad"
      });
    } finally {
      setBusy(false);
    }
  }

  const loadHistory = async (selectedStore = storeId) => {
    if (!supabase || !selectedStore) return;
    const client = supabase;
    setHistoryLoading(true);
    setHistoryReady(false);
    const { data, error } = await client
      .from("opname_sessions").select("*").eq("store_id", selectedStore).order("started_at", { ascending: false }).limit(50);
    if (error) {
      setHistoryLoading(false);
      notify(`Gagal memuat riwayat sesi: ${error.message}`, "bad");
      return;
    }
    const sessions = (data ?? []) as SessionRow[];
    const sessionIds = sessions.map(row => row.id);
    const nonImeiSummary = new Map<string, { uncounted: number; missing: number }>();
    if (sessionIds.length) {
      const { data: nonImeiItems, error: nonImeiError } = await fetchAllPages(async (from, to) => await client
        .from("session_non_imei_stock_items")
        .select("session_id,material,expected_quantity,counted_quantity")
        .in("session_id", sessionIds)
        .order("session_id")
        .order("material")
        .range(from, to));
      if (nonImeiError) {
        setHistoryLoading(false);
        notify(`Gagal memuat kekurangan riwayat SO: ${nonImeiError.message}`, "bad");
        return;
      }
      for (const item of nonImeiItems ?? []) {
        const summary = nonImeiSummary.get(item.session_id) ?? { uncounted: 0, missing: 0 };
        if (item.counted_quantity === null) summary.uncounted += 1;
        else summary.missing += Math.max(Number(item.expected_quantity) - Number(item.counted_quantity), 0);
        nonImeiSummary.set(item.session_id, summary);
      }
    }
    const summarizedSessions = sessions.map(row => ({
      ...row,
      uncounted_non_imei: nonImeiSummary.get(row.id)?.uncounted ?? 0,
      missing_non_imei: nonImeiSummary.get(row.id)?.missing ?? 0
    }));
    setHistory(summarizedSessions);
    setExportSessionId(current => summarizedSessions.some(row => row.id === current && row.status === "closed")
      ? current
      : summarizedSessions.find(row => row.status === "closed")?.id || "");
    setHistoryLoading(false);
    setHistoryReady(true);
  };

  const loadAdminSessionHistory = async () => {
    if (!supabase || profile?.role !== "super_admin") return;
    const client = supabase;
    const { data, error } = await fetchAllPages(async (from, to) => await client.from("opname_sessions")
      .select("*").order("started_at", { ascending: false }).order("id").range(from, to));
    if (error) { notify(`Gagal memuat riwayat sesi seluruh toko: ${error.message}`, "bad"); return; }
    const sessions = (data ?? []) as SessionRow[];
    if (!sessions.length) {
      setAdminSessionHistory([]);
      return;
    }
    const { data: nonImeiItems, error: nonImeiError } = await fetchAllPages(async (from, to) => await client
      .from("session_non_imei_stock_items")
      .select("session_id,expected_quantity,counted_quantity")
      .in("session_id", sessions.map(row => row.id))
      .order("session_id")
      .order("material")
      .range(from, to));
    if (nonImeiError) { notify(`Gagal memuat kelengkapan riwayat sesi: ${nonImeiError.message}`, "bad"); return; }
    const nonImeiSummary = new Map<string, { uncounted: number; missing: number }>();
    for (const item of nonImeiItems ?? []) {
      const summary = nonImeiSummary.get(item.session_id) ?? { uncounted: 0, missing: 0 };
      if (item.counted_quantity === null) summary.uncounted += 1;
      else summary.missing += Math.max(Number(item.expected_quantity) - Number(item.counted_quantity), 0);
      nonImeiSummary.set(item.session_id, summary);
    }
    setAdminSessionHistory(sessions.map(row => ({
      ...row,
      uncounted_non_imei: nonImeiSummary.get(row.id)?.uncounted ?? 0,
      missing_non_imei: nonImeiSummary.get(row.id)?.missing ?? 0
    })));
  };

  async function showAccountHistory(accountId: string) {
    if (!supabase || profile?.role !== "super_admin") return;
    if (selectedHistoryAccountId === accountId) {
      accountHistoryRequest.current += 1;
      setSelectedHistoryAccountId(null);
      setSelectedAccountSessions([]);
      setSelectedAccountUploads([]);
      setAccountHistoryLoading(false);
      return;
    }

    const requestId = ++accountHistoryRequest.current;
    setSelectedHistoryAccountId(accountId);
    setSelectedAccountSessions([]);
    setSelectedAccountUploads([]);
    setAccountHistoryLoading(true);
    const client = supabase;
    const [createdSessions, scanEventsForAccount, nonImeiCountsForAccount, uploadedFiles] = await Promise.all([
      fetchAllPages(async (from, to) => await client.from("opname_sessions")
        .select("id").eq("created_by", accountId).order("id").range(from, to)),
      fetchAllPages(async (from, to) => await client.from("scan_events")
        .select("session_id").eq("scanned_by", accountId).order("session_id").order("id").range(from, to)),
      fetchAllPages(async (from, to) => await client.from("session_non_imei_stock_items")
        .select("session_id").eq("counted_by", accountId).order("session_id").order("material").range(from, to)),
      fetchAllPages(async (from, to) => await client.from("opname_uploads")
        .select("id,store_id,file_name,object_path,file_size,uploaded_at,retention_policy,expires_at")
        .eq("uploaded_by", accountId).order("uploaded_at", { ascending: false }).order("id").range(from, to))
    ]);
    if (accountHistoryRequest.current !== requestId) return;
    const queryError = createdSessions.error || scanEventsForAccount.error || nonImeiCountsForAccount.error || uploadedFiles.error;
    if (queryError) {
      setAccountHistoryLoading(false);
      notify(`Gagal memuat riwayat akun: ${queryError.message}`, "bad");
      return;
    }
    setSelectedAccountUploads((uploadedFiles.data ?? []) as UploadedFileRow[]);

    const sessionIds = new Set<string>();
    createdSessions.data?.forEach(row => sessionIds.add(row.id));
    scanEventsForAccount.data?.forEach(row => sessionIds.add(row.session_id));
    nonImeiCountsForAccount.data?.forEach(row => sessionIds.add(row.session_id));
    if (!sessionIds.size) {
      setAccountHistoryLoading(false);
      window.requestAnimationFrame(() => {
        document.getElementById("account-session-history")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
      return;
    }

    const { data, error } = await fetchAllPages(async (from, to) => await client.from("opname_sessions").select("*")
      .in("id", [...sessionIds]).order("started_at", { ascending: false }).order("id").range(from, to));
    if (accountHistoryRequest.current !== requestId) return;
    setAccountHistoryLoading(false);
    if (error) { notify(`Gagal memuat sesi akun: ${error.message}`, "bad"); return; }
    setSelectedAccountSessions((data ?? []) as SessionRow[]);
    window.requestAnimationFrame(() => {
      document.getElementById("account-session-history")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  async function deleteUploadedFile(file: UploadedFileRow) {
    if (!supabase || profile?.role !== "super_admin") return;
    if (!window.confirm(`Hapus file "${file.file_name}" dari arsip Supabase?`)) return;

    setBusy(true);
    const { error: storageError } = await supabase.storage.from("opname-uploads").remove([file.object_path]);
    if (storageError) {
      setBusy(false);
      notify(`Gagal menghapus file dari penyimpanan: ${storageError.message}`, "bad");
      return;
    }

    const { error: metadataError } = await supabase.from("opname_uploads").delete().eq("id", file.id);
    setBusy(false);
    if (metadataError) {
      notify(`File sudah dihapus dari penyimpanan, tetapi catatan arsip gagal dihapus: ${metadataError.message}`, "bad");
      return;
    }
    setSelectedAccountUploads(current => current.filter(item => item.id !== file.id));
    notify(`File "${file.file_name}" berhasil dihapus.`, "good");
  }

  async function setUploadedFileRetention(file: UploadedFileRow, policy: "manual" | "one_month") {
    if (!supabase || profile?.role !== "super_admin" || policy === file.retention_policy) return;
    setBusy(true);
    const { data, error } = await supabase.rpc("set_opname_upload_retention", {
      p_upload_id: file.id,
      p_retention_policy: policy
    });
    setBusy(false);
    if (error) {
      notify(`Gagal mengubah masa simpan file: ${error.message}`, "bad");
      return;
    }
    if (!data) {
      notify("Pengaturan retensi tersimpan tetapi tidak dikembalikan database.", "bad");
      return;
    }
    const updated = data as Pick<UploadedFileRow, "id" | "retention_policy" | "expires_at">;
    setSelectedAccountUploads(rows => rows.map(item => item.id === updated.id ? { ...item, ...updated } : item));
    notify(policy === "manual"
      ? `File "${file.file_name}" akan disimpan sampai dihapus manual.`
      : `File "${file.file_name}" dijadwalkan terhapus satu bulan setelah tanggal unggah.`, "good");
  }

  useEffect(() => {
    setHistory([]);
    setHistoryReady(false);
    if (!storeId) return;
    (async () => {
      const { data, error } = await supabase!
        .from("opname_sessions").select("*").eq("store_id", storeId).eq("status", "active")
        .order("started_at", { ascending: false }).limit(1).maybeSingle();
      if (error) { notify(`Gagal memeriksa sesi aktif: ${error.message}`, "bad"); return; }
      const currentSession = data as SessionRow | null;
      await loadStock(storeId, currentSession?.id);
      await loadNonImeiStock(storeId, currentSession?.id);
      await loadHistory(storeId);
      setActiveSession(currentSession);
    })();
  }, [storeId]);

  useEffect(() => {
    if (!supabase || !storeId) return;
    const client = supabase;
    const channel = client.channel(`store-sessions-${storeId}`)
      .on("postgres_changes", {
        event: "*",
        schema: "public",
        table: "opname_sessions",
        filter: `store_id=eq.${storeId}`
      }, payload => {
        const updatedSession = payload.new as SessionRow;
        if (payload.eventType === "INSERT" && updatedSession.status === "active") {
          setActiveSession(updatedSession);
          void loadStock(storeId, updatedSession.id);
          void loadNonImeiStock(storeId, updatedSession.id);
        } else if (payload.eventType === "UPDATE" && updatedSession.status === "active") {
          setActiveSession(updatedSession);
          void loadStock(storeId, updatedSession.id);
          void loadNonImeiStock(storeId, updatedSession.id);
          void loadHistory(storeId);
        } else if (payload.eventType === "UPDATE" && updatedSession.status === "closed") {
          void stopCamera();
          setActiveSession(current => current?.id === updatedSession.id ? null : current);
          void loadHistory(storeId);
        } else if (payload.eventType === "DELETE") {
          const deletedSession = payload.old as { id?: string };
          if (activeSession?.id === deletedSession.id) {
            void stopCamera();
            setActiveSession(null);
            void loadStock(storeId);
            void loadNonImeiStock(storeId);
          }
          void loadHistory(storeId);
        }
      })
      .subscribe(status => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          notify("Koneksi realtime sesi toko terputus. Muat ulang halaman untuk mencoba kembali.", "bad");
        }
      });
    return () => { void client.removeChannel(channel); };
  }, [storeId, activeSession?.id]);

  const applyScanEvent = useCallback((event: ScanEvent) => {
    if (!event.id || scanEventIds.current.has(event.id)) return;
    scanEventIds.current.add(event.id);
    setScanEvents(events => [event, ...events].slice(0, 30));
    if (event.result === "duplicate") setDuplicates(value => value + 1);
    if (event.result === "found") {
      setStock(rows => {
        const exactImei = normalizeImei(event.imei);
        let matches = rows.filter(row => row.imei === exactImei);
        if (!matches.length) {
          const matchKey = imeiMatchKey(event.imei);
          matches = rows.filter(row => imeiMatchKey(row.imei) === matchKey);
        }
        if (matches.length !== 1) return rows;
        const matchedImei = matches[0].imei;
        return rows.map(row => row.imei === matchedImei
          ? { ...row, found: true, method: event.method || "Realtime", time: event.scanned_at }
          : row);
      });
    }
  }, []);

  const playScanSound = useCallback((result: ScanEvent["result"], eventId: string) => {
    if (!window.AudioContext) return;
    if (playedScanIds.current.has(eventId)) return;
    playedScanIds.current.add(eventId);
    const context = audioContext.current ?? new window.AudioContext();
    audioContext.current = context;
    void context.resume().then(() => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = result === "found" ? 880 : 260;
      gain.gain.setValueAtTime(0.16, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.16);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.16);
    }).catch(error => {
      const detail = error instanceof Error ? error.message : "audio tidak tersedia";
      notify(`Scan tersimpan, tetapi bunyi indikator gagal diputar: ${detail}`, "bad");
    });
  }, []);

  const prepareScanAudio = () => {
    if (!window.AudioContext) return;
    audioContext.current ??= new window.AudioContext();
    void audioContext.current.resume().catch(error => {
      const detail = error instanceof Error ? error.message : "audio tidak tersedia";
      notify(`Audio scan tidak dapat diaktifkan: ${detail}`, "bad");
    });
  };

  useEffect(() => {
    if (!supabase || !activeSession) return;
    const client = supabase;
    scanEventIds.current = new Set();
    playedScanIds.current = new Set();
    setScanEventFilter("all");
    setScanEvents([]);
    setDuplicates(0);
    const channel = client.channel(`opname-${activeSession.id}`)
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "scan_events",
        filter: `session_id=eq.${activeSession.id}`
      }, payload => {
        const event = payload.new as ScanEvent;
        applyScanEvent(event);
        playScanSound(event.result, event.id);
      })
      .subscribe(status => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          notify("Koneksi realtime terputus. Muat ulang halaman untuk mencoba kembali.", "bad");
        }
      });
    (async () => {
      const { data, error } = await client.from("scan_events")
        .select("id,imei,result,method,scanned_at,scanned_by_name").eq("session_id", activeSession.id)
        .order("scanned_at", { ascending: false });
      if (error) { notify(`Gagal memuat hasil sesi aktif: ${error.message}`, "bad"); return; }
      [...(data ?? [])].reverse().forEach(event => applyScanEvent(event as ScanEvent));
    })();
    return () => { void client.removeChannel(channel); };
  }, [activeSession, applyScanEvent, playScanSound]);

  useEffect(() => {
    if (!supabase || !activeSession) return;
    const client = supabase;
    const channel = client.channel(`non-imei-counts-${activeSession.id}`)
      .on("postgres_changes", {
        event: "UPDATE",
        schema: "public",
        table: "session_non_imei_stock_items",
        filter: `session_id=eq.${activeSession.id}`
      }, payload => {
        const updated = payload.new as NonImeiStockRow;
        setNonImeiStock(rows => rows.map(row => row.material === updated.material ? {
          ...row,
          counted_quantity: updated.counted_quantity,
          counted_by_name: updated.counted_by_name,
          counted_at: updated.counted_at
        } : row));
      })
      .subscribe(status => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          notify("Koneksi realtime hitungan non-IMEI terputus.", "bad");
        }
      });
    return () => { void client.removeChannel(channel); };
  }, [activeSession]);

  const loadOnlineUsers = async () => {
    if (!supabase) return;
    const { data, error } = await supabase.rpc("get_online_users");
    if (error) { notify(`Gagal memantau akun online: ${error.message}`, "bad"); return; }
    setOnlineUsers((data ?? []) as OnlineUser[]);
  };

  const loadStoreOverview = async () => {
    if (!supabase) return;
    setStoreOverviewHistoryLoading(true);
    const [overviewResult, historyResult] = await Promise.all([
      supabase.rpc("get_store_so_overview"),
      supabase.rpc("get_store_so_history")
    ]);
    if (overviewResult.error) {
      notify(`Gagal memuat ringkasan SO toko: ${overviewResult.error.message}`, "bad");
    } else {
      setStoreOverview(prioritizeIncompleteStores(excludeAdminStore((overviewResult.data ?? []) as StoreOverviewRow[])));
    }

    if (historyResult.error) {
      setStoreOverviewHistoryError(historyResult.error.message);
      notify(`Gagal memuat riwayat SO untuk dashboard TSH: ${historyResult.error.message}`, "bad");
    } else {
      const historyRows = excludeAdminStore((historyResult.data ?? []) as StoreOverviewHistoryRow[]);
      setStoreOverviewHistory(historyRows.sort((a, b) => b.started_at.localeCompare(a.started_at)
        || a.store_name.localeCompare(b.store_name)));
      setStoreOverviewHistoryError(null);
    }
    setStoreOverviewHistoryLoading(false);
  };

  const loadProfiles = async () => {
    if (!supabase || profile?.role !== "super_admin") return;
    const { data, error } = await supabase.from("profiles")
      .select("id,full_name,email,role,store_id,must_change_password").order("full_name");
    if (error) { notify(`Gagal memuat pengguna: ${error.message}`, "bad"); return; }
    setProfiles((data ?? []) as Profile[]);
  };

  const loadMasterStockStoreIds = async () => {
    if (!supabase || profile?.role !== "super_admin") return;
    const client = supabase;
    setMasterStockStoresLoading(true);
    setMasterStockStoresError(null);
    const { data, error } = await client.rpc("get_stores_with_data_to_clear");
    const rpcStoreIds = ((data ?? []) as Array<{ store_id: string }>).map(row => row.store_id);
    if (!error && rpcStoreIds.length) {
      setMasterStockStoreIds(new Set(rpcStoreIds));
      setMasterStockStoresLoading(false);
      return;
    }

    const { data: storeRows, error: storesError } = await fetchAllPages(async (from, to) => await client
      .from("stores").select("id,name").order("name").order("id").range(from, to));
    if (storesError) {
      const detail = error ? `${error.message}; ${storesError.message}` : storesError.message;
      setMasterStockStoresError(detail);
      setMasterStockStoresLoading(false);
      notify(`Gagal memuat toko yang masih memiliki data untuk dihapus: ${detail}`, "bad");
      return;
    }

    const candidateStores = ((storeRows ?? []) as StoreRow[]).filter(store => !isAdminStoreName(store.name));
    const storeIdsWithData = new Set<string>();
    for (let offset = 0; offset < candidateStores.length; offset += 5) {
      const batch = candidateStores.slice(offset, offset + 5);
      const checks = await Promise.all(batch.map(async store => {
        const results = await Promise.all([
          client.from("stock_items").select("store_id").eq("store_id", store.id).limit(1).maybeSingle(),
          client.from("non_imei_stock_items").select("store_id").eq("store_id", store.id).limit(1).maybeSingle(),
          client.from("opname_sessions").select("store_id").eq("store_id", store.id).limit(1).maybeSingle(),
          client.from("opname_uploads").select("store_id").eq("store_id", store.id).limit(1).maybeSingle()
        ]);
        const failedQuery = results.find(result => result.error);
        return {
          storeId: store.id,
          hasData: results.some(result => result.data !== null),
          error: failedQuery?.error ?? null
        };
      }));
      const failedCheck = checks.find(result => result.error);
      if (failedCheck?.error) {
        const detail = failedCheck.error.message;
        setMasterStockStoresError(detail);
        setMasterStockStoresLoading(false);
        notify(`Gagal memeriksa data toko ${failedCheck.storeId}: ${detail}`, "bad");
        return;
      }
      checks.forEach(result => {
        if (result.hasData) storeIdsWithData.add(result.storeId);
      });
    }

    setMasterStockStoreIds(storeIdsWithData);
    setMasterStockStoresLoading(false);
  };

  async function deleteAccount(account: Profile) {
    if (!supabase || profile?.role !== "super_admin") return;
    if (account.id === profile.id) {
      notify("Super Admin tidak dapat menghapus akunnya sendiri.", "bad");
      return;
    }
    if (!window.confirm(
      `Hapus akun ${account.full_name || account.email || account.id}? Pengguna tidak dapat login lagi dan akun akan dihapus dari daftar. Riwayat sesi, scan, dan file tetap disimpan.`
    )) return;

    setBusy(true);
    const { error } = await supabase.functions.invoke("admin-delete-user", {
      body: { user_id: account.id }
    });
    setBusy(false);
    if (error) {
      let detail = error.message;
      if (error.context instanceof Response) {
        try {
          const responseBody: unknown = await error.context.clone().json();
          if (responseBody && typeof responseBody === "object" && "error" in responseBody
            && typeof responseBody.error === "string") {
            detail = responseBody.error;
          }
        } catch {
          detail = error.message;
        }
      }
      notify(`Gagal menghapus akun: ${detail}`, "bad");
      return;
    }

    setProfiles(current => current.filter(row => row.id !== account.id));
    setOnlineUsers(current => current.filter(row => row.user_id !== account.id));
    if (selectedHistoryAccountId === account.id) {
      accountHistoryRequest.current += 1;
      setSelectedHistoryAccountId(null);
      setSelectedAccountSessions([]);
      setSelectedAccountUploads([]);
      setAccountHistoryLoading(false);
    }
    notify(`Akun ${account.full_name || account.email || account.id} berhasil dihapus dari daftar dan akses login dicabut.`, "good");
  }

  useEffect(() => {
    if (!profile) return;
    if (profile.role === "super_admin") {
      loadProfiles();
      loadOnlineUsers();
      loadAdminSessionHistory();
      loadMasterStockStoreIds();
    }
    if (profile.role === "tsh") loadStoreOverview();
  }, [profile]);

  useEffect(() => {
    if (!supabase || !session || !profile) return;
    const client = supabase;
    const updatePresence = async () => {
      const { error } = await client.rpc("update_user_presence", {
        p_store_id: storeId || null,
        p_session_id: activeSession?.id || null,
        p_is_online: true
      });
      if (error) notify(`Gagal memperbarui status online: ${error.message}`, "bad");
    };
    void updatePresence();
    const timer = window.setInterval(updatePresence, 30_000);
    return () => window.clearInterval(timer);
  }, [session?.user.id, profile?.id, storeId, activeSession?.id]);

  useEffect(() => {
    if (profile?.role !== "super_admin") return;
    const timer = window.setInterval(loadOnlineUsers, 10_000);
    return () => window.clearInterval(timer);
  }, [profile?.role]);

  useEffect(() => {
    if (profile?.role !== "tsh") return;
    const timer = window.setInterval(loadStoreOverview, 20_000);
    return () => window.clearInterval(timer);
  }, [profile?.role]);

  const foundCount = useMemo(() => stock.filter(row => row.found).length, [stock]);
  const hasClosedSessionHistory = history.some(row => row.status === "closed");
  const showSessionWorkspace = Boolean(activeSession);
  const progress = stock.length ? Math.round(foundCount / stock.length * 100) : 0;
  const nonImeiTotals = useMemo(() => nonImeiStock.reduce((totals, row) => ({
    expected: totals.expected + row.expected_quantity,
    counted: totals.counted + (row.counted_quantity ?? 0),
    countedItems: totals.countedItems + (row.counted_quantity === null ? 0 : 1),
    missing: totals.missing + (row.counted_quantity === null ? 0 : Math.max(row.expected_quantity - row.counted_quantity, 0)),
    surplus: totals.surplus + (row.counted_quantity === null ? 0 : Math.max(row.counted_quantity - row.expected_quantity, 0))
  }), { expected: 0, counted: 0, countedItems: 0, missing: 0, surplus: 0 }), [nonImeiStock]);
  const storeOverviewHistorySummary = useMemo(
    () => summarizeStoreOverviewHistory(storeOverviewHistory),
    [storeOverviewHistory]
  );
  const storeOverviewHistoryTrend = useMemo(
    () => buildStoreOverviewTrend(storeOverviewHistory),
    [storeOverviewHistory]
  );
  const storeOverviewWeeklyReports = useMemo(
    () => buildStoreOverviewWeeklyReports(storeOverviewHistory),
    [storeOverviewHistory]
  );
  const storeOverviewReportMonths = useMemo(
    () => [...new Set(storeOverviewWeeklyReports.map(report => report.monthKey))].sort((a, b) => b.localeCompare(a)),
    [storeOverviewWeeklyReports]
  );
  const selectedStoreOverviewReportMonth = storeOverviewReportMonths.includes(tshReportMonth)
    ? tshReportMonth
    : storeOverviewReportMonths[0] || "";
  const selectedStoreOverviewWeeklyReports = storeOverviewWeeklyReports
    .filter(report => report.monthKey === selectedStoreOverviewReportMonth);
  const filteredStoreOverviewHistory = useMemo(() => {
    const query = tshHistorySearch.trim().toLowerCase();
    return storeOverviewHistory.filter(row => (tshHistoryStatus === "all" || row.status === tshHistoryStatus)
      && (!query || `${row.store_name} ${row.session_name}`.toLowerCase().includes(query)));
  }, [storeOverviewHistory, tshHistorySearch, tshHistoryStatus]);
  const maxStoreOverviewWeekSessions = Math.max(
    1,
    ...storeOverviewHistoryTrend.map(point => point.sessionCount)
  );
  const filteredStock = useMemo(() => stock.filter(row => {
    const matchesFilter = filter === "all" || (filter === "found" && row.found) || (filter === "missing" && !row.found);
    const query = search.trim().toLowerCase();
    const numericQuery = imeiMatchKey(query);
    const matchesSearch = !query || [row.imei, row.brand, row.type].join(" ").toLowerCase().includes(query)
      || (/^[0-9]+$/.test(numericQuery) && /^[0-9]+$/.test(imeiMatchKey(row.imei))
        && imeiMatchKey(row.imei).includes(numericQuery));
    return matchesFilter && matchesSearch;
  }), [stock, filter, search]);
  const filteredScanEvents = useMemo(() => scanEventFilter === "duplicate"
    ? scanEvents.filter(event => event.result === "duplicate")
    : scanEvents, [scanEvents, scanEventFilter]);
  const focusStockList = (nextFilter: "all" | "found" | "missing") => {
    setFilter(nextFilter);
    setScanEventFilter("all");
    document.getElementById("imei-list")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const focusDuplicateScans = () => {
    setScanEventFilter("duplicate");
    document.getElementById("scan-log")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  async function signIn(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) notify(error.message, "bad");
    setBusy(false);
  }

  async function sendPasswordReset(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: window.location.origin
    });
    setBusy(false);
    if (error) {
      notify(`Gagal mengirim email pemulihan: ${error.message}`, "bad");
      return;
    }
    notify("Jika email terdaftar, tautan pemulihan password akan dikirim.", "good");
  }

  async function signOut() {
    const { error: presenceError } = await supabase!.rpc("update_user_presence", {
      p_store_id: null,
      p_session_id: null,
      p_is_online: false
    });
    if (presenceError) notify(`Gagal memperbarui status online saat keluar: ${presenceError.message}`, "bad");
    const { error } = await supabase!.auth.signOut();
    if (error) { notify(`Gagal keluar: ${error.message}`, "bad"); return; }
    setProfile(null); setStoreId(""); setActiveSession(null);
    setNeedsPasswordSetup(false);
    setShowPasswordForm(false);
    setCurrentPassword("");
    setInvitePassword("");
    setInvitePasswordConfirm("");
  }

  async function savePasswordChange(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase || !session) return;
    if (invitePassword.length < 8) {
      notify("Password baru minimal 8 karakter.", "bad");
      return;
    }
    if (invitePassword !== invitePasswordConfirm) {
      notify("Konfirmasi password tidak sama.", "bad");
      return;
    }
    setBusy(true);
    if (!needsPasswordSetup) {
      if (!currentPassword || !session.user.email) {
        setBusy(false);
        notify("Masukkan password saat ini untuk melanjutkan.", "bad");
        return;
      }
      const { error: verifyError } = await supabase.auth.signInWithPassword({
        email: session.user.email,
        password: currentPassword
      });
      if (verifyError) {
        setBusy(false);
        notify(`Password saat ini tidak valid: ${verifyError.message}`, "bad");
        return;
      }
    }
    const { error } = await supabase.auth.updateUser({ password: invitePassword });
    if (error) {
      setBusy(false);
      notify(`Gagal menetapkan password: ${error.message}`, "bad");
      return;
    }
    const { error: profileError } = await supabase.rpc("complete_password_setup");
    setBusy(false);
    if (profileError) {
      notify(`Password berubah, tetapi status pergantian belum tersimpan: ${profileError.message}`, "bad");
      return;
    }
    setNeedsPasswordSetup(false);
    setShowPasswordForm(false);
    setProfile(current => current ? { ...current, must_change_password: false } : current);
    setCurrentPassword("");
    setInvitePassword("");
    setInvitePasswordConfirm("");
    window.history.replaceState({}, document.title, window.location.pathname);
    notify("Password berhasil diperbarui.", "good");
  }

  async function importStockFile(file: File) {
    if (!supabase || !session?.user.id || !storeId || profile?.role !== "store_leader") {
      notify("Hanya Store Leader yang dapat mengimpor stok.", "bad");
      return;
    }
    if (historyLoading || !historyReady || history.some(row => !isOpnameComplete(row))) {
      notify("Selesaikan semua opname sebelumnya hingga 100% sebelum memasukkan file stok baru.", "bad");
      return;
    }
    const client = supabase;
    let serialRows: unknown[][];
    let nonImeiRows: unknown[][] = [];
    try {
      if (file.name.toLowerCase().endsWith(".csv")) {
        const rows = parseDelimitedText(await file.text());
        if (hasNonImeiMasterHeaders(rows)) {
          serialRows = [];
          nonImeiRows = rows;
        } else {
          serialRows = rows;
        }
      } else if (file.name.toLowerCase().endsWith(".xlsx")) {
        const { default: readXlsxFile } = await import("read-excel-file/browser");
        const sheets = await readXlsxFile(file);
        const imeiSheet = sheets.find(sheet => normalizeSheetName(sheet.sheet) === "masterdataimei")
          ?? sheets.find(sheet => hasImeiMasterHeaders(sheet.data));
        const nonImeiSheet = sheets.find(sheet => normalizeSheetName(sheet.sheet) === "masterdatanonimei")
          ?? sheets.find(sheet => hasNonImeiMasterHeaders(sheet.data));
        if (imeiSheet || nonImeiSheet) {
          serialRows = imeiSheet?.data ?? [];
          nonImeiRows = nonImeiSheet?.data ?? [];
        } else if (sheets.length === 1) {
          serialRows = sheets[0].data;
        } else {
          throw new Error("Header IMEI atau Material/Actual Inventory tidak ditemukan pada sheet Excel.");
        }
      } else {
        throw new Error("Format file tidak didukung. Pilih CSV atau Excel .xlsx.");
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : "format file tidak dapat dibaca";
      notify(`Gagal membaca file stok: ${detail}`, "bad");
      return;
    }
    let imeiItems: ImeiImportItem[] = [];
    let nonImeiItems: NonImeiImportItem[] = [];
    let rowsWithoutSerial = 0;
    let duplicateImeiRows = 0;
    let imeiRowsRead = 0;
    try {
      if (serialRows.length) {
        const parsedImei = parseImeiMaster(serialRows);
        imeiItems = parsedImei.items;
        rowsWithoutSerial = parsedImei.rowsWithoutSerial;
        duplicateImeiRows = parsedImei.duplicateRows;
        imeiRowsRead = parsedImei.rowsRead;
      }
      if (nonImeiRows.length) nonImeiItems = parseNonImeiMaster(nonImeiRows);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "format data tidak valid";
      notify(`Stok tidak diimpor: ${detail}`, "bad");
      return;
    }
    if (!imeiItems.length && !nonImeiItems.length) {
      notify("Tidak ada data IMEI atau barang non-IMEI yang dapat diimpor.", "bad");
      return;
    }

    const fileExtension = file.name.toLowerCase().endsWith(".csv") ? "csv" : "xlsx";
    const uploadId = crypto.randomUUID();
    const objectPath = `${storeId}/${session.user.id}/${uploadId}.${fileExtension}`;
    setBusy(true);
    const previousUploads = await fetchAllPages(async (from, to) => await client.from("opname_uploads")
      .select("id,object_path")
      .eq("store_id", storeId)
      .order("uploaded_at")
      .range(from, to));
    if (previousUploads.error) {
      setBusy(false);
      notify(`Stok tidak diimpor karena arsip file lama gagal diperiksa: ${previousUploads.error.message}`, "bad");
      return;
    }

    const { error: uploadError } = await supabase.storage.from("opname-uploads").upload(objectPath, file, {
      contentType: file.type || (fileExtension === "csv" ? "text/csv" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    });
    if (uploadError) {
      setBusy(false);
      notify(`File stok tidak diimpor karena gagal disimpan ke arsip: ${uploadError.message}`, "bad");
      return;
    }

    const { error: recordError } = await supabase.from("opname_uploads").insert({
      id: uploadId,
      store_id: storeId,
      uploaded_by: session.user.id,
      file_name: file.name,
      file_extension: fileExtension,
      object_path: objectPath,
      file_size: file.size
    });
    if (recordError) {
      const { error: cleanupError } = await supabase.storage.from("opname-uploads").remove([objectPath]);
      setBusy(false);
      notify(
        `File stok tidak diimpor karena catatan arsip gagal disimpan: ${recordError.message}${cleanupError ? ` File di penyimpanan juga gagal dibersihkan: ${cleanupError.message}` : ""}`,
        "bad"
      );
      return;
    }

    const { error } = await supabase!.rpc("import_opname_stock", {
      p_store_id: storeId,
      p_imei_items: imeiItems,
      p_non_imei_items: nonImeiItems
    });
    if (error) {
      const { error: storageCleanupError } = await supabase.storage.from("opname-uploads").remove([objectPath]);
      let metadataCleanupError: string | null = null;
      if (!storageCleanupError) {
        const { error: deleteError } = await supabase.from("opname_uploads").delete().eq("object_path", objectPath);
        metadataCleanupError = deleteError?.message ?? null;
      }
      setBusy(false);
      notify(
        `Stok gagal diimpor: ${error.message}`
        + (storageCleanupError ? ` File baru gagal dibersihkan dari penyimpanan: ${storageCleanupError.message}` : "")
        + (metadataCleanupError ? ` Catatan arsip file baru gagal dibersihkan: ${metadataCleanupError}` : ""),
        "bad"
      );
      return;
    }

    if (previousUploads.data.length) {
      const oldObjectPaths = previousUploads.data.map(upload => upload.object_path);
      const oldUploadIds = previousUploads.data.map(upload => upload.id);
      const { error: oldStorageError } = await supabase.storage.from("opname-uploads").remove(oldObjectPaths);
      if (oldStorageError) {
        setBusy(false);
        await loadStock(storeId);
        await loadNonImeiStock(storeId);
        notify(
          `Stok baru berhasil diimpor, tetapi file lama gagal dihapus dari penyimpanan: ${oldStorageError.message}. Riwayat opname tetap aman.`,
          "bad"
        );
        return;
      }

      const { data: deletedUploads, error: oldMetadataError } = await supabase.from("opname_uploads")
        .delete()
        .in("id", oldUploadIds)
        .select("id");
      if (oldMetadataError || deletedUploads?.length !== oldUploadIds.length) {
        setBusy(false);
        await loadStock(storeId);
        await loadNonImeiStock(storeId);
        notify(
          `Stok baru berhasil diimpor dan file lama dihapus, tetapi sebagian catatan arsip lama gagal dihapus${oldMetadataError ? `: ${oldMetadataError.message}` : "."} Riwayat opname tetap aman.`,
          "bad"
        );
        return;
      }
    }

    setBusy(false);
    await loadStock(storeId);
    await loadNonImeiStock(storeId);
    notify(
      `${imeiItems.length} IMEI unik dari ${imeiRowsRead} baris data dan ${nonImeiItems.length} material non-IMEI berhasil dimuat. File upload lama dihapus; riwayat dan snapshot sesi opname tetap tersimpan.`
      + (rowsWithoutSerial ? ` ${rowsWithoutSerial} baris IMEI tanpa serial dilewati.` : "")
      + (duplicateImeiRows ? ` ${duplicateImeiRows} baris IMEI duplikat digabung.` : ""),
      "good"
    );
  }

  async function importAccountsFile(file: File) {
    if (!supabase || profile?.role !== "super_admin") {
      notify("Hanya Super Admin yang dapat mengimpor akun.", "bad");
      return;
    }
    setBusy(true);
    setAccountImportFailures([]);
    try {
      const { default: readXlsxFile } = await import("read-excel-file/browser");
      const sheets = await readXlsxFile(file);
      const accountSheet = sheets.find(sheet => normalizeSheetName(sheet.sheet) === "daftarakun");
      if (!accountSheet) throw new Error("Sheet DAFTAR AKUN tidak ditemukan.");
      const accounts = parseAccountTemplate(accountSheet.data, stores);
      const knownStoreIds = new Set(stores.map(store => store.id.toUpperCase()));
      const storesToCreate = new Map<string, StoreRow>();
      for (const account of accounts) {
        if (account.store_id && account.store_name && !knownStoreIds.has(account.store_id.toUpperCase())) {
          storesToCreate.set(account.store_id, { id: account.store_id, name: account.store_name });
        }
      }
      if (storesToCreate.size) {
        const newStores = [...storesToCreate.values()];
        const { error: storeError } = await supabase.from("stores").insert(newStores);
        if (storeError) {
          notify(`Gagal membuat toko dari template: ${storeError.message}`, "bad");
          return;
        }
        setStores(current => [...current, ...newStores].sort((a, b) => a.name.localeCompare(b.name)));
      }
      const { data, error } = await supabase.functions.invoke("admin-create-user", {
        body: { accounts }
      });
      if (error) {
        let detail = error.message;
        if (error.context instanceof Response) {
          try {
            const responseBody: unknown = await error.context.clone().json();
            if (typeof responseBody === "object" && responseBody !== null) {
              if ("error" in responseBody && typeof responseBody.error === "string") {
                detail = responseBody.error;
              }
              if ("failures" in responseBody && Array.isArray(responseBody.failures)) {
                const failures = responseBody.failures.filter((failure): failure is AccountImportFailure => {
                  if (typeof failure !== "object" || failure === null) return false;
                  return "row_number" in failure && typeof failure.row_number === "number"
                    && "message" in failure && typeof failure.message === "string"
                    && (!("email" in failure) || typeof failure.email === "string");
                });
                setAccountImportFailures(failures);
              }
            }
          } catch (parseError) {
            console.error("Could not read the account import error response:", parseError);
          }
        }
        notify(`Gagal mengimpor akun: ${detail}`, "bad");
        return;
      }
      const created = Array.isArray(data?.created) ? data.created as Profile[] : [];
      const failures = Array.isArray(data?.failures) ? data.failures as AccountImportFailure[] : [];
      setAccountImportFailures(failures);
      if (created.length) await loadProfiles();
      notify(
        `${created.length} akun berhasil dibuat${failures.length ? `; ${failures.length} gagal. Periksa rincian tanpa password di bawah.` : "."}`,
        failures.length ? "bad" : "good"
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : "format file tidak dapat dibaca";
      notify(`Gagal membaca template akun: ${detail}`, "bad");
    } finally {
      setBusy(false);
    }
  }

  async function startSession() {
    if (!supabase || !storeId || !session) return;
    setBusy(true);
    const { data, error } = await supabase.rpc("start_opname_session", {
      p_store_id: storeId,
      p_name: sessionName.trim() || "Stock Opname"
    });
    setBusy(false);
    if (error) { notify(`Gagal memulai sesi: ${error.message}`, "bad"); return; }
    const newSession = (data?.[0] ?? null) as SessionRow | null;
    if (!newSession) { notify("Database tidak mengembalikan sesi aktif.", "bad"); return; }
    await loadStock(storeId, newSession.id);
    await loadNonImeiStock(storeId, newSession.id);
    setDuplicates(0);
    scanEventIds.current = new Set();
    setActiveSession(newSession);
    notify(newSession.created_by === session.user.id
      ? `Sesi opname ${stores.find(s => s.id === storeId)?.name || storeId} dimulai.`
      : `Bergabung ke sesi aktif di ${stores.find(s => s.id === storeId)?.name || storeId}.`, "good");
  }

  async function finishSession() {
    if (!supabase || !activeSession) return;
    setBusy(true);
    const { error } = await supabase.from("opname_sessions").update({
      ended_at: new Date().toISOString(),
      status: "closed",
      total_expected: stock.length,
      total_found: foundCount
    }).eq("id", activeSession.id).eq("status", "active");
    setBusy(false);
    if (error) { notify(error.message, "bad"); return; }
    await stopCamera();
    setActiveSession(null);
    await loadHistory(storeId);
    notify("Sesi opname disimpan dan ditutup.", "good");
  }

  async function resumeSession(row: SessionRow) {
    if (!supabase || profile?.role !== "store_leader" || activeSession) return;
    setBusy(true);
    const { data, error } = await supabase.rpc("resume_opname_session", { p_session_id: row.id });
    setBusy(false);
    if (error) { notify(`Gagal melanjutkan sesi: ${error.message}`, "bad"); return; }
    const resumedSession = (data?.[0] ?? null) as SessionRow | null;
    if (!resumedSession) { notify("Database tidak mengembalikan sesi yang dilanjutkan.", "bad"); return; }
    await loadStock(row.store_id, resumedSession.id);
    await loadNonImeiStock(row.store_id, resumedSession.id);
    setSessionName(resumedSession.name);
    setActiveSession(resumedSession);
    await loadHistory(row.store_id);
    notify(`Sesi ${resumedSession.name} dilanjutkan. Hasil scan sebelumnya tetap tersimpan.`, "good");
  }

  async function deleteOpnameSession(row: SessionRow) {
    if (!supabase || profile?.role !== "super_admin") return;
    const storeName = stores.find(store => store.id === row.store_id)?.name || row.store_id;
    if (!window.confirm(`Hapus sesi "${row.name}" di ${storeName}? Semua hasil dan riwayat scan sesi ini akan dihapus permanen.`)) return;
    setBusy(true);
    const { error } = await supabase.rpc("delete_opname_session", { p_session_id: row.id });
    setBusy(false);
    if (error) { notify(`Gagal menghapus sesi: ${error.message}`, "bad"); return; }
    setAdminSessionHistory(rows => rows.filter(item => item.id !== row.id));
    setSelectedAccountSessions(rows => rows.filter(item => item.id !== row.id));
    notify(`Sesi "${row.name}" dan seluruh data terkait berhasil dihapus.`, "good");
  }

  async function recordScan(raw: string, method: string) {
    prepareScanAudio();
    const code = normalizeImei(raw);
    if (!activeSession) { notify("Mulai sesi opname terlebih dahulu.", "bad"); return; }
    if (!/^[0-9A-Z\/.*_]{8,40}$/.test(code)) { notify("Format IMEI/serial tidak valid.", "bad"); return; }
    notify(`Kode ${code} terbaca, memeriksa stok...`, "neutral");
    const { data, error } = await supabase!.rpc("record_imei_scan", {
      p_session_id: activeSession.id,
      p_imei: code,
      p_method: method
    });
    if (error) { notify(`Gagal menyimpan scan: ${error.message}`, "bad"); return; }
    const result = data as { result: ScanEvent["result"] | "ambiguous"; event_id?: string | null; imei: string; scanned_at?: string | null; scanned_by_name?: string | null };
    if (result.result === "ambiguous") {
      notify(`IMEI ${code} cocok dengan lebih dari satu nomor stok. Periksa file master data; scan tidak dicatat.`, "bad");
      return;
    }
    if (result.result === "unlisted") {
      notify(`IMEI ${code} tidak ada di data stok.`, "bad");
      return;
    }
    if (!result.event_id || !result.scanned_at) {
      notify("Database tidak mengembalikan detail hasil scan.", "bad");
      return;
    }
    playScanSound(result.result, result.event_id);
    applyScanEvent({
      id: result.event_id,
      imei: result.imei,
      result: result.result,
      method,
      scanned_at: result.scanned_at,
      scanned_by_name: result.scanned_by_name ?? null
    });
    if (result.result === "found") notify(`IMEI ${code} berhasil dihitung.`, "good");
    else notify(`IMEI ${code} sudah pernah dihitung dalam sesi ini.`, "bad");
  }

  async function saveNonImeiCount(material: string) {
    if (!supabase || !activeSession) return;
    const currentItem = nonImeiStock.find(item => item.material === material);
    if (!currentItem) { notify("Material tidak ditemukan pada sesi aktif.", "bad"); return; }
    const rawCount = nonImeiDrafts[material] ?? String(currentItem.counted_quantity ?? "");
    const countedQuantity = Number(rawCount);
    if (!rawCount.trim() || !Number.isFinite(countedQuantity) || countedQuantity < 0) {
      notify("Jumlah fisik harus berupa angka nol atau lebih.", "bad");
      return;
    }

    setBusy(true);
    const { data, error } = await supabase.rpc("record_non_imei_count", {
      p_session_id: activeSession.id,
      p_material: material,
      p_counted_quantity: countedQuantity
    });
    setBusy(false);
    if (error) { notify(`Gagal menyimpan hitungan ${material}: ${error.message}`, "bad"); return; }
    const result = (data?.[0] ?? null) as {
      material: string;
      counted_quantity: number | string;
      counted_by_name: string | null;
      counted_at: string;
    } | null;
    if (!result) { notify("Hitungan tersimpan tetapi data tidak dikembalikan database.", "bad"); return; }
    setNonImeiStock(rows => rows.map(row => row.material === material ? {
      ...row,
      counted_quantity: Number(result.counted_quantity),
      counted_by_name: result.counted_by_name,
      counted_at: result.counted_at
    } : row));
    setNonImeiDrafts(drafts => {
      const next = { ...drafts };
      delete next[material];
      return next;
    });
    notify(`Hitungan ${material} tersimpan.`, "good");
  }

  async function startCamera() {
    if (!activeSession) { notify("Mulai sesi opname terlebih dahulu.", "bad"); return; }
    if (scannerRef.current?.isScanning) { notify("Kamera sudah aktif.", "neutral"); return; }
    prepareScanAudio();
    try {
      const scanner = new Html5Qrcode("reader", {
        verbose: false,
        formatsToSupport: [
          Html5QrcodeSupportedFormats.CODE_128,
          Html5QrcodeSupportedFormats.CODE_39,
          Html5QrcodeSupportedFormats.CODE_93,
          Html5QrcodeSupportedFormats.DATA_MATRIX,
          Html5QrcodeSupportedFormats.EAN_13,
          Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.ITF,
          Html5QrcodeSupportedFormats.QR_CODE,
          Html5QrcodeSupportedFormats.UPC_A,
          Html5QrcodeSupportedFormats.UPC_E,
          Html5QrcodeSupportedFormats.UPC_EAN_EXTENSION
        ]
      });
      scannerRef.current = scanner;
      await scanner.start(
        { facingMode: "environment" },
        { fps: 25, disableFlip: true },
        decoded => {
          const code = normalizeImei(decoded);
          const now = Date.now();
          for (const [recentCode, scannedAt] of recentCameraScans.current) {
            if (now - scannedAt >= 1500) recentCameraScans.current.delete(recentCode);
          }
          const lastScannedAt = recentCameraScans.current.get(code);
          if (lastScannedAt && now - lastScannedAt < 1500) return;
          recentCameraScans.current.set(code, now);
          void recordScan(decoded, "Kamera");
        },
        () => {}
      );
      notify("Kamera aktif. Barcode dan QR dapat dibaca di seluruh area kamera; tidak harus di tengah.", "neutral");
    } catch (error) {
      const detail = error instanceof Error ? ` ${error.message}` : "";
      notify(`Kamera gagal dibuka. Izinkan akses kamera dan gunakan HTTPS.${detail}`, "bad");
    }
  }

  async function stopCamera() {
    const scanner = scannerRef.current;
    if (scanner?.isScanning) {
      try {
        await scanner.stop();
        scanner.clear();
      } catch (error) {
        const detail = error instanceof Error ? error.message : "kesalahan tidak diketahui";
        notify(`Gagal mematikan kamera: ${detail}`, "bad");
      }
    }
    scannerRef.current = null;
  }

  function exportResultsWorkbook() {
    if (!stock.length) return;
    const safeStoreId = storeId.replace(/[^A-Z0-9_-]/gi, "-");
    const filename = `hasil-rekap-${safeStoreId}-${new Date().toISOString().slice(0, 10)}.xlsx`;
    downloadWorkbook(filename, buildStockResultAndRecapSheets(
      stock,
      stores.find(store => store.id === storeId)?.name || storeId,
      activeSession?.name || "-"
    ));
    notify("Excel Hasil dan Rekap berhasil diunduh. Data scan duplikat tidak disertakan.", "good");
  }

  async function exportOpnamePdf() {
    if (!supabase) return;
    const client = supabase;
    const selectedSession = history.find(row => row.id === exportSessionId && row.status === "closed");
    if (!selectedSession) {
      notify("Pilih sesi opname yang sudah selesai untuk membuat PDF.", "bad");
      return;
    }

    setBusy(true);
    const [stockResult, eventsResult, nonImeiResult] = await Promise.all([
      fetchAllPages(async (from, to) => await client.from("session_stock_items")
        .select("imei")
        .eq("session_id", selectedSession.id)
        .order("imei")
        .range(from, to)),
      fetchAllPages(async (from, to) => await client.from("scan_events")
        .select("id,imei,result,method,scanned_at")
        .eq("session_id", selectedSession.id)
        .order("scanned_at")
        .order("id")
        .range(from, to)),
      fetchAllPages(async (from, to) => await client.from("session_non_imei_stock_items")
        .select("material,expected_quantity,counted_quantity")
        .eq("session_id", selectedSession.id)
        .order("material")
        .range(from, to))
    ]);
    setBusy(false);

    if (stockResult.error) { notify(`Gagal memuat master data sesi: ${stockResult.error.message}`, "bad"); return; }
    if (eventsResult.error) { notify(`Gagal memuat hasil scan sesi: ${eventsResult.error.message}`, "bad"); return; }
    if (nonImeiResult.error) { notify(`Gagal memuat hasil opname non-IMEI: ${nonImeiResult.error.message}`, "bad"); return; }

    const systemSerial = (stockResult.data ?? []).length;
    const foundSerialSet = new Set(
      (eventsResult.data ?? [])
        .filter(event => event.result === "found")
        .map(event => normalizeImei(event.imei))
    );
    const foundSerial = foundSerialSet.size;
    const missingSerial = Math.max(systemSerial - foundSerial, 0);
    const unlistedSerial = (eventsResult.data ?? []).filter(event => event.result === "unlisted").length;
    const nonImeiRows = nonImeiResult.data ?? [];
    const systemNonSerial = nonImeiRows.reduce((total, row) => total + Number(row.expected_quantity || 0), 0);
    const physicalNonSerial = nonImeiRows.reduce((total, row) => total + (row.counted_quantity === null ? 0 : Number(row.counted_quantity || 0)), 0);
    const uncountedNonSerial = nonImeiRows.filter(row => row.counted_quantity === null).length;
    const storeName = stores.find(store => store.id === selectedSession.store_id)?.name || selectedSession.store_id;
    const eventDate = selectedSession.ended_at || selectedSession.started_at;
    const formattedDate = formatOpnameDate(eventDate);

    const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    pdf.setDrawColor(20, 31, 53);
    pdf.setLineWidth(1.4);
    pdf.rect(3, 3, pageWidth - 6, pageHeight - 6);

    try {
      const logoResponse = await fetch(`${import.meta.env.BASE_URL}erajaya-logo.png`);
      if (logoResponse.ok) {
        const logoBlob = await logoResponse.blob();
        const logoDataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(logoBlob);
        });
        pdf.addImage(logoDataUrl, "PNG", 7, 6, 12, 12);
      }
    } catch {
      pdf.setFillColor(219, 31, 45);
      pdf.rect(7, 6, 12, 12, "F");
    }

    pdf.setTextColor(20, 31, 53);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(13);
    pdf.text("BERITA ACARA STOCK OPNAME ERAFONE", pageWidth / 2, 14, { align: "center" });
    pdf.setDrawColor(219, 31, 45);
    pdf.setLineWidth(0.6);
    pdf.line(7, 22, pageWidth - 7, 22);

    pdf.setTextColor(20, 31, 53);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(11);
    pdf.text("Hari & Tanggal", 10, 31);
    pdf.text(":", 72, 31);
    pdf.setFont("helvetica", "normal");
    pdf.text(formattedDate, 78, 31);

    pdf.setFont("helvetica", "bold");
    pdf.text("Kode Outlet", 10, 37);
    pdf.text(":", 72, 37);
    pdf.setFont("helvetica", "normal");
    pdf.text(selectedSession.store_id, 78, 37);

    pdf.setFont("helvetica", "bold");
    pdf.text("Nama Outlet", 10, 43);
    pdf.text(":", 72, 43);
    pdf.setFont("helvetica", "normal");
    pdf.text(storeName, 78, 43);

    pdf.setFont("helvetica", "bold");
    pdf.text("Hasil Stock Opname Stock Serial dan Stock Non Serial dengan detail sebagai berikut :", 10, 52);

    const drawValueLine = (label: string, value: string | number, y: number) => {
      pdf.setFont("helvetica", "bold");
      pdf.text(label, 10, y);
      pdf.text(":", 72, y);
      pdf.setFont("helvetica", "normal");
      pdf.text(String(value), 78, y);
    };
    drawValueLine("Stock by System Serial", systemSerial, 63);
    drawValueLine("Stock by System Non Serial", systemNonSerial, 70);
    drawValueLine("Stock fisik Serial", foundSerial, 77);
    drawValueLine("Stock fisik Non Serial", physicalNonSerial, 84);
    drawValueLine("Selisih Serial / Tidak terdaftar", `${missingSerial} / ${unlistedSerial}`, 91);
    pdf.setFont("helvetica", "bold");
    pdf.text("Remark / Keterangan", 10, 98);
    pdf.text(":", 72, 98);
    pdf.setFont("helvetica", "normal");
    const remarkLines = pdf.splitTextToSize(minutesNotes.trim() || "-", pageWidth - 84);
    pdf.text(remarkLines, 78, 98);

    const signatureHeaderY = Math.max(119, 103 + remarkLines.length * 5);
    const signatureLineY = signatureHeaderY + 36;
    const signerNameY = signatureLineY + 6;
    const signerRoleY = signatureLineY + 13;
    pdf.setFont("helvetica", "bold");
    pdf.text("Tanggal,", 10, signatureHeaderY);
    pdf.setFont("helvetica", "normal");
    pdf.text(formattedDate, 28, signatureHeaderY);

    pdf.setFont("helvetica", "bold");
    pdf.text("Mengetahui", pageWidth - 52, signatureHeaderY, { align: "center" });
    pdf.setFont("helvetica", "normal");
    pdf.setDrawColor(20, 31, 53);
    pdf.setLineWidth(0.3);
    pdf.line(10, signatureLineY, 62, signatureLineY);
    pdf.line(pageWidth / 2 - 34, signatureLineY, pageWidth / 2 + 18, signatureLineY);
    pdf.line(pageWidth - 78, signatureLineY, pageWidth - 26, signatureLineY);
    pdf.text(profile?.full_name || session?.user.email || "-", 10, signerNameY);
    pdf.text(minutesWitness.trim() || "-", pageWidth / 2 - 34, signerNameY);
    pdf.text("Store Leader", 10, signerRoleY);
    pdf.text("ERO PIC", pageWidth / 2 - 34, signerRoleY);
    pdf.text("TSH", pageWidth - 52, signerRoleY, { align: "center" });

    const safeStoreName = selectedSession.store_id.replace(/[^A-Z0-9_-]/gi, "-");
    pdf.save(`berita-acara-stock-opname-${safeStoreName}-${selectedSession.started_at.slice(0, 10)}.pdf`);
    notify(
      `PDF berita acara berhasil diunduh. Hasil fisik: ${foundSerial} IMEI, ${physicalNonSerial} non-IMEI (${uncountedNonSerial} material belum dihitung).`,
      "good"
    );
  }

  async function exportOpnameWorkbook() {
    if (!supabase) return;
    const client = supabase;
    const selectedSession = history.find(row => row.id === exportSessionId && row.status === "closed");
    if (!selectedSession) {
      notify("Pilih sesi opname yang sudah selesai untuk membuat Excel.", "bad");
      return;
    }

    setBusy(true);
    const [stockResult, eventsResult, nonImeiResult] = await Promise.all([
      fetchAllPages(async (from, to) => await client.from("session_stock_items")
        .select("imei,brand,device_type")
        .eq("session_id", selectedSession.id)
        .order("imei")
        .range(from, to)),
      fetchAllPages(async (from, to) => await client.from("scan_events")
        .select("id,imei,result,method,scanned_by_name,scanned_at")
        .eq("session_id", selectedSession.id)
        .order("scanned_at")
        .order("id")
        .range(from, to)),
      fetchAllPages(async (from, to) => await client.from("session_non_imei_stock_items")
        .select("material,description,expected_quantity,counted_quantity,counted_by_name,counted_at")
        .eq("session_id", selectedSession.id)
        .order("material")
        .range(from, to))
    ]);
    setBusy(false);
    if (stockResult.error) { notify(`Gagal memuat master data sesi: ${stockResult.error.message}`, "bad"); return; }
    if (eventsResult.error) { notify(`Gagal memuat hasil scan sesi: ${eventsResult.error.message}`, "bad"); return; }
    if (nonImeiResult.error) { notify(`Gagal memuat hasil opname non-IMEI: ${nonImeiResult.error.message}`, "bad"); return; }

    const imeiMaster = (stockResult.data ?? []).map(row => ({
      imei: normalizeImei(row.imei),
      brand: row.brand || "-",
      type: row.device_type || "-"
    }));
    const nonImeiMaster = (nonImeiResult.data ?? []).map(row => ({
      material: row.material,
      description: row.description || "-",
      expected: Number(row.expected_quantity),
      counted: row.counted_quantity === null ? null : Number(row.counted_quantity),
      countedBy: row.counted_by_name || "-",
      countedAt: row.counted_at
    }));
    const events = (eventsResult.data ?? []) as ScanEvent[];
    const foundByImei = new Map(events.filter(event => event.result === "found")
      .map(event => [normalizeImei(event.imei), event]));
    const resultRows: Array<Array<string | number>> = [
      ["Jenis", "No.", "IMEI / Material", "Brand", "Tipe / Deskripsi", "Stok Sistem", "Hasil Fisik / Status", "Selisih Fisik - Sistem", "Karyawan", "Metode", "Waktu"]
    ];
    imeiMaster.forEach((item, index) => {
      const found = foundByImei.get(item.imei);
      resultRows.push([
        "IMEI",
        index + 1,
        item.imei,
        item.brand,
        item.type,
        1,
        found ? 1 : 0,
        found ? 0 : -1,
        found?.scanned_by_name || "-",
        found?.method || "-",
        found ? new Date(found.scanned_at).toLocaleString("id-ID") : "-"
      ]);
    });
    excludeDuplicateScanEvents(events).filter(event => event.result !== "found").forEach(event => {
      resultRows.push([
        "IMEI",
        resultRows.length,
        normalizeImei(event.imei),
        "-",
        "-",
        0,
        event.result === "duplicate" ? "Duplikat" : "Tidak terdaftar",
        0,
        event.scanned_by_name || "-",
        event.method || "-",
        new Date(event.scanned_at).toLocaleString("id-ID")
      ]);
    });
    nonImeiMaster.forEach((item, index) => {
      resultRows.push([
        "Non-IMEI",
        index + 1,
        item.material,
        "-",
        item.description,
        item.expected,
        item.counted ?? "Belum dihitung",
        item.counted === null ? "-" : item.counted - item.expected,
        item.countedBy,
        "Hitung manual",
        item.countedAt ? new Date(item.countedAt).toLocaleString("id-ID") : "-"
      ]);
    });

    const expected = imeiMaster.length;
    const found = foundByImei.size;
    const missing = Math.max(0, expected - found);
    const unlisted = events.filter(event => event.result === "unlisted").length;
    const nonImeiExpected = nonImeiMaster.reduce((total, item) => total + item.expected, 0);
    const nonImeiCounted = nonImeiMaster.reduce((total, item) => total + (item.counted ?? 0), 0);
    const storeName = stores.find(store => store.id === selectedSession.store_id)?.name || selectedSession.store_id;
    const minutesDate = formatOpnameDate(selectedSession.ended_at || selectedSession.started_at);
    const minutesSheet = buildOpnameMinutesSheet({
      storeName,
      storeCode: selectedSession.store_id,
      date: minutesDate,
      systemSerial: expected,
      systemNonSerial: nonImeiExpected,
      physicalSerial: found,
      physicalNonSerial: nonImeiCounted,
      missingSerial: missing,
      unlistedSerial: unlisted,
      notes: minutesNotes.trim() || "-",
      preparedBy: profile?.full_name || session?.user.email || "-",
      witness: minutesWitness.trim() || "-"
    });
    const minutesMerges = [
      "A1:L1",
      "A3:D3", "F3:L3", "A4:D4", "F4:L4", "A5:D5", "F5:L5",
      "A7:L7",
      "A8:D8", "F8:L8", "A9:D9", "F9:L9", "A10:D10", "F10:L10",
      "A11:D11", "F11:L11", "A12:D12", "F12:L12", "A13:D13", "F13:L13",
      "A15:B15", "C15:D15", "E15:H15", "I15:L15",
      "A18:D18", "E18:H18", "I18:L18",
      "A19:D19", "E19:H19", "I19:L19"
    ];
    const minutesCellStyles: Record<string, number> = {
      A1: 10,
      A7: 14,
      A15: 16,
      C15: 13,
      I15: 17,
      A18: 18,
      E18: 18,
      I18: 18,
      A19: 17,
      E19: 17,
      I19: 17
    };
    for (const rowNumber of [3, 4, 5, 8, 9, 10, 11, 12, 13]) {
      minutesCellStyles[`A${rowNumber}`] = 11;
      minutesCellStyles[`E${rowNumber}`] = 12;
      minutesCellStyles[`F${rowNumber}`] = rowNumber === 13 ? 15 : 13;
    }
    for (let columnIndex = 0; columnIndex < 12; columnIndex++) {
      minutesCellStyles[`${columnName(columnIndex)}2`] = 20;
    }
    for (const columnIndex of [1, 2, 3, 5, 6, 7, 9, 10]) {
      minutesCellStyles[`${columnName(columnIndex)}17`] = 19;
    }
    const minutesCellBorders: Record<string, number> = {};
    for (let columnIndex = 0; columnIndex < 12; columnIndex++) {
      const column = columnName(columnIndex);
      minutesCellBorders[`${column}1`] = columnIndex === 0 ? 15 : columnIndex === 11 ? 16 : 13;
      minutesCellBorders[`${column}19`] = columnIndex === 0 ? 17 : columnIndex === 11 ? 18 : 14;
    }
    for (let rowNumber = 2; rowNumber <= 18; rowNumber++) {
      minutesCellBorders[`A${rowNumber}`] = rowNumber === 2 ? 21 : 11;
      minutesCellBorders[`L${rowNumber}`] = rowNumber === 2 ? 22 : 12;
    }
    const notesLineCount = (minutesNotes.trim() || "-")
      .split("\n")
      .reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 58)), 0);
    const intro = "Hasil Stock Opname Stock Serial dan Stock Non Serial dengan detail sebagai berikut :";
    const introLineCount = Math.max(1, Math.ceil(intro.length / 100));
    let logoImage: Uint8Array;
    try {
      const logoResponse = await fetch(`${import.meta.env.BASE_URL}erajaya-logo.png`);
      if (!logoResponse.ok) throw new Error(`HTTP ${logoResponse.status}`);
      logoImage = new Uint8Array(await logoResponse.arrayBuffer());
    } catch (error) {
      const detail = error instanceof Error ? error.message : "kesalahan tidak diketahui";
      notify(`Gagal memuat logo ERA untuk Excel: ${detail}`, "bad");
      return;
    }
    const safeStoreName = selectedSession.store_id.replace(/[^A-Z0-9_-]/gi, "-");
    downloadWorkbook(`hasil-so-${safeStoreName}-${selectedSession.started_at.slice(0, 10)}.xlsx`, [
      {
        name: "Master Data",
        rows: [
          ["MASTER DATA IMEI"],
          ["No.", "IMEI / Serial", "Brand", "Tipe"],
          ...imeiMaster.map((item, index) => [index + 1, item.imei, item.brand, item.type]),
          [],
          ["MASTER DATA NON-IMEI"],
          ["No.", "Material", "Deskripsi", "Stok Sistem (Actual Inventory)"],
          ...nonImeiMaster.map((item, index) => [index + 1, item.material, item.description, item.expected])
        ]
      },
      { name: "Hasil SO", rows: resultRows },
      {
        ...minutesSheet,
        columnWidths: Array.from({ length: 12 }, () => 8.5),
        rowHeights: {
          1: 36,
          2: 4,
          3: 21,
          4: 21,
          5: 21,
          6: 8,
          7: Math.max(24, introLineCount * 18),
          8: 21,
          9: 21,
          10: 21,
          11: 21,
          12: 21,
          13: Math.max(21, notesLineCount * 18),
          14: 10,
          15: 21,
          16: 20,
          17: 28,
          18: 22,
          19: 22
        },
        mergeCells: minutesMerges,
        cellStyles: minutesCellStyles,
        cellBorders: minutesCellBorders,
        printLandscape: true,
        hideGridlines: true,
        logoImage
      }
    ]);
    notify("Excel 3 sheet berhasil diunduh; master data berisi bagian IMEI dan non-IMEI.", "good");
  }

  async function createStore(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase || profile?.role !== "super_admin") return;
    const id = newStoreId.trim().toUpperCase();
    const name = newStoreName.trim();
    if (isAdminStoreName(name)) {
      notify("Admin bukan toko dan tidak dapat ditambahkan sebagai toko.", "bad");
      return;
    }
    if (!/^[A-Z0-9_-]{2,20}$/.test(id) || !name) {
      notify("Kode toko harus 2-20 karakter dan nama toko wajib diisi.", "bad");
      return;
    }
    setBusy(true);
    const { data, error } = await supabase.from("stores").insert({ id, name }).select("id,name").single();
    setBusy(false);
    if (error) { notify(`Gagal menambahkan toko: ${error.message}`, "bad"); return; }
    setStores(rows => [...rows, data as StoreRow].sort((a, b) => a.name.localeCompare(b.name)));
    setNewStoreId("");
    setNewStoreName("");
    notify(`Toko ${name} berhasil ditambahkan.`, "good");
  }

  async function inviteAccount(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase || profile?.role !== "super_admin") return;
    const name = inviteName.trim();
    const accountEmail = inviteEmail.trim().toLowerCase();
    if (!name || !accountEmail || (inviteRole !== "tsh" && !inviteStoreId)) {
      notify("Nama dan email wajib diisi. Pilih toko untuk role Store Leader atau Karyawan.", "bad");
      return;
    }

    setBusy(true);
    const { data, error } = await supabase.functions.invoke("admin-create-user", {
      body: {
        full_name: name,
        email: accountEmail,
        store_id: inviteRole === "tsh" ? null : inviteStoreId,
        role: inviteRole
      }
    });
    setBusy(false);
    if (error) {
      let detail = error.message;
      if (error.context instanceof Response) {
        try {
          const responseBody: unknown = await error.context.clone().json();
          if (typeof responseBody === "object" && responseBody !== null
            && "error" in responseBody && typeof responseBody.error === "string") {
            detail = responseBody.error;
          }
        } catch (parseError) {
          console.error("Could not read the account invitation error response:", parseError);
        }
      }
      notify(`Gagal mendaftarkan akun: ${detail}`, "bad");
      return;
    }

    const invitedUser = data?.user as {
      id: string;
      email: string;
      full_name: string;
      role: Profile["role"];
      store_id: string | null;
      must_change_password: boolean;
    } | undefined;
    if (!invitedUser) {
      notify("Undangan dikirim tetapi data akun tidak dikembalikan server.", "bad");
      return;
    }
    setProfiles(rows => [
      ...rows.filter(row => row.id !== invitedUser.id),
      { ...invitedUser }
    ].sort((a, b) => (a.full_name || a.email || "").localeCompare(b.full_name || b.email || "")));
    setInviteName("");
    setInviteEmail("");
    setInviteStoreId("");
    setInviteRole("staff");
    notify(`Undangan aktivasi dikirim ke ${invitedUser.email}.`, "good");
  }

  function updateProfileDraft(id: string, key: "role" | "store_id", value: string) {
    setProfiles(rows => rows.map(row => row.id === id
      ? key === "role"
        ? {
          ...row,
          role: value === "super_admin" || value === "tsh" || value === "store_leader" ? value : "staff",
          store_id: value === "tsh" || value === "super_admin" ? null : row.store_id
        }
        : { ...row, store_id: value || null }
      : row));
  }

  async function saveProfileAccess(row: Profile) {
    if (!supabase || profile?.role !== "super_admin") return;
    if ((row.role === "store_leader" || row.role === "staff") && !row.store_id) {
      notify("Pilih toko untuk role Store Leader atau Karyawan.", "bad");
      return;
    }
    setBusy(true);
    const { data, error } = await supabase.from("profiles")
      .update({ role: row.role, store_id: row.store_id })
      .eq("id", row.id).select("id,full_name,email,role,store_id,must_change_password").single();
    setBusy(false);
    if (error) { notify(`Gagal menyimpan akses pengguna: ${error.message}`, "bad"); return; }
    setProfiles(rows => rows.map(item => item.id === row.id ? data as Profile : item));
    if (profile.id === row.id) setProfile(data as Profile);
    notify(`Hak akses ${row.full_name || row.id} berhasil diperbarui.`, "good");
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
      {forgotPassword ? <>
        <div className="brand-mark"><PackageSearch size={28} /></div>
        <h1>Lupa password</h1>
        <p className="muted">Tautan pemulihan akan dikirim ke email yang terdaftar.</p>
        <form onSubmit={sendPasswordReset}>
          <label>Email<input type="email" value={email} onChange={event => setEmail(event.target.value)} required /></label>
          <button className="btn primary" disabled={busy}>Kirim tautan pemulihan</button>
        </form>
        {message.text !== "Siap digunakan." && <div className={`status ${message.type}`}>{message.text}</div>}
        <button className="link-btn" type="button" onClick={() => { setForgotPassword(false); notify("Siap digunakan."); }}>Kembali ke login</button>
      </> : <>
        <div className="brand-mark"><PackageSearch size={28} /></div>
        <h1>Stock Opname IMEI</h1>
        <p className="muted">Masuk untuk memulai rekonsiliasi stok.</p>
        <form onSubmit={signIn}>
          <label>Email<input type="email" value={email} onChange={event => setEmail(event.target.value)} required /></label>
          <label>Password<input type="password" value={password} onChange={event => setPassword(event.target.value)} minLength={6} required /></label>
          <button className="btn primary" disabled={busy}>Masuk</button>
        </form>
        {message.text !== "Siap digunakan." && <div className={`status ${message.type}`}>{message.text}</div>}
        <button className="link-btn" type="button" onClick={() => { setForgotPassword(true); notify("Siap digunakan."); }}>Lupa password?</button>
      </>}
    </section><footer className="auth-credit">©2026 | opname | helmialatas</footer></main>
  );

  if (needsPasswordSetup) return (
    <main className="auth-page"><section className="auth-card">
      <div className="brand-mark"><PackageSearch size={28} /></div>
      <h1>Ganti password</h1>
      <p className="muted">{profile?.must_change_password
        ? "Password default harus diganti sebelum menggunakan aplikasi."
        : "Buat password baru untuk menyelesaikan aktivasi atau pemulihan akun."}</p>
      <form onSubmit={savePasswordChange}>
        <label>Password baru<input type="password" value={invitePassword} onChange={event => setInvitePassword(event.target.value)} minLength={8} autoComplete="new-password" required /></label>
        <label>Ulangi password<input type="password" value={invitePasswordConfirm} onChange={event => setInvitePasswordConfirm(event.target.value)} minLength={8} autoComplete="new-password" required /></label>
        <button className="btn primary" disabled={busy}>Simpan password & lanjut</button>
      </form>
      {message.text !== "Siap digunakan." && <div className={`status ${message.type}`}>{message.text}</div>}
      <button className="link-btn" type="button" onClick={signOut}>Keluar</button>
    </section><footer className="auth-credit">©2026 | opname | helmialatas</footer></main>
  );

  return (
    <>
      <header className="topbar">
        <div className="brand"><div className="brand-mark small-mark"><PackageSearch size={20} /></div><div><strong>STOCK OPNAME IMEI</strong><span>Multi-store inventory control</span></div></div>
        <div className="user-menu"><UserRound size={16} /><span>{profile?.full_name || session.user.email}</span>
          <button className="btn topbar-action" onClick={() => setShowPasswordForm(value => !value)}><KeyRound size={15} /> Ganti password</button>
          <button className="icon-btn" title="Keluar" onClick={signOut}><LogOut size={17} /></button></div>
      </header>
      <main className="app-shell">
        <div className="page-title"><div><h1>{profile?.role === "super_admin" ? "Pemantauan Akun" : profile?.role === "tsh" ? "Pemantauan Toko" : "Stock Opname"}</h1>
          <p>{profile?.role === "super_admin" ? "Pantau akun online dan aktivitas opname." : profile?.role === "tsh" ? "Pantau status opname dan selisih seluruh toko." : "Scan, rekonsiliasi, dan simpan hasil per toko."}</p></div>
          <div className="role-chip">{profile?.role === "super_admin" ? "Super Admin" : profile?.role === "tsh" ? "TSH" : profile?.role === "store_leader" ? "Store Leader" : "Karyawan"}</div></div>

        {showPasswordForm && <section className="card password-card">
          <div className="section-head"><h2>Ganti password</h2><button className="btn alt" onClick={() => setShowPasswordForm(false)}>Tutup</button></div>
          <form className="password-form" onSubmit={savePasswordChange}>
            <label>Password saat ini<input type="password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} autoComplete="current-password" required /></label>
            <label>Password baru<input type="password" value={invitePassword} onChange={event => setInvitePassword(event.target.value)} minLength={8} autoComplete="new-password" required /></label>
            <label>Ulangi password<input type="password" value={invitePasswordConfirm} onChange={event => setInvitePasswordConfirm(event.target.value)} minLength={8} autoComplete="new-password" required /></label>
            <button className="btn primary" disabled={busy}>Simpan password</button>
          </form>
          {message.text !== "Siap digunakan." && <div className={`status ${message.type}`}>{message.text}</div>}
        </section>}

        {profile?.role === "super_admin" && <section className="card">
          <div className="section-head"><div><h2>Akun online & sesi aktif</h2><p className="hint">Akun dianggap online jika heartbeat diterima dalam 90 detik terakhir.</p></div>
            <button className="btn alt" onClick={loadOnlineUsers}>Perbarui</button></div>
          <div className="stats">
            <div className="stat"><span>Akun online</span><b>{onlineUsers.length}</b></div>
            <div className="stat"><span>Sedang melakukan SO</span><b>{onlineUsers.filter(user => user.is_doing_opname).length}</b></div>
          </div>
          <div className="table-wrap"><table><thead><tr><th>Nama akun</th><th>Role</th><th>Toko</th><th>Aktivitas</th><th>Terakhir online</th></tr></thead>
            <tbody>{onlineUsers.map(user => <tr key={user.user_id}><td>
              <button type="button" className="link-btn account-name-link" onClick={() => void showAccountHistory(user.user_id)}>
                {user.full_name || user.email || user.user_id}
              </button><small className="sub-cell">{user.email}</small></td>
              <td>{user.role}</td><td>{user.store_name || "-"}</td><td>{user.is_doing_opname ? `Sedang SO${user.session_name ? `: ${user.session_name}` : ""}` : "Online"}</td>
              <td>{new Date(user.last_seen).toLocaleString("id-ID")}</td></tr>)}
              {!onlineUsers.length && <tr><td colSpan={5} className="empty">Belum ada akun yang online.</td></tr>}
            </tbody></table></div>
        </section>}

        {profile?.role === "super_admin" && <section className="card">
          <div className="section-head"><div><h2>Master stok semua toko</h2>
            <p className="hint">Menampilkan toko yang masih memiliki master stok, riwayat sesi, atau arsip unggahan. Hapus seluruh data toko tanpa menunggu opname selesai 100%.</p></div>
            <button className="btn alt" onClick={loadMasterStockStoreIds} disabled={masterStockStoresLoading}>Perbarui</button></div>
          {masterStockActionMessage && <div className={`status ${masterStockActionMessage.type}`} role="status" aria-live="polite">
            {masterStockActionMessage.text}
          </div>}
          <div className="table-wrap"><table><thead><tr><th>Kode toko</th><th>Nama toko</th><th>Aksi</th></tr></thead>
            <tbody>{stores.filter(store => masterStockStoreIds.has(store.id)).map(store => <tr key={store.id}>
              <td className="mono">{store.id}</td><td>{store.name}</td>
              <td><button className="btn danger" onClick={() => void deleteStoreMasterStockAsAdmin(store)} disabled={busy}>
                <Trash2 size={15} /> Hapus master stok
              </button></td>
            </tr>)}
              {masterStockStoresError && <tr><td colSpan={3} className="empty">
                Gagal memuat daftar: {masterStockStoresError}. Pastikan migrasi super-admin-clear-store-history sudah dijalankan.
              </td></tr>}
              {!masterStockStoresError && masterStockStoresLoading && <tr><td colSpan={3} className="empty">Memuat toko dengan data yang dapat dihapus...</td></tr>}
              {!masterStockStoresError && !masterStockStoresLoading && !stores.some(store => masterStockStoreIds.has(store.id))
                && <tr><td colSpan={3} className="empty">Tidak ada toko dengan data yang dapat dihapus.</td></tr>}
            </tbody></table></div>
        </section>}

        {profile?.role === "super_admin" && <section className="card">
          <div className="section-head"><div><h2>Riwayat SO semua toko</h2>
            <p className="hint">Hapus sesi dari toko mana pun di daftar ini atau buka nama akun untuk melihat dan menghapus sesi yang terkait dengan akun. Data sesi dihapus otomatis setelah 12 bulan.</p></div>
            <button className="btn alt" onClick={loadAdminSessionHistory}>Perbarui</button></div>
          <div className="table-wrap"><table><thead><tr><th>Tanggal mulai</th><th>Toko</th><th>Sesi</th><th>Status</th><th>Stok IMEI</th><th>Dibuat oleh</th><th>Aksi</th></tr></thead>
            <tbody>{adminSessionHistory.map(row => <tr key={row.id}>
              <td>{new Date(row.started_at).toLocaleString("id-ID")}</td>
              <td>{stores.find(store => store.id === row.store_id)?.name || row.store_id}</td>
              <td>{row.name}</td>
              <td><span className={`pill ${row.status === "active" ? "missing" : (
                row.total_expected <= row.total_found
                  && (row.uncounted_non_imei ?? 0) === 0
                  && (row.missing_non_imei ?? 0) === 0 ? "ok" : "missing"
              )}`}>{row.status === "active" ? "Aktif" : (
                row.total_expected <= row.total_found
                  && (row.uncounted_non_imei ?? 0) === 0
                  && (row.missing_non_imei ?? 0) === 0 ? "Selesai 100%" : "Belum lengkap"
              )}</span></td>
              <td>{row.status === "active"
                ? "Progress tersedia setelah sesi ditutup"
                : row.total_expected <= row.total_found
                  && (row.uncounted_non_imei ?? 0) === 0
                  && (row.missing_non_imei ?? 0) === 0
                  ? `Lengkap (${row.total_found}/${row.total_expected})`
                  : `${Math.max(row.total_expected - row.total_found, 0)} belum ditemukan (${row.total_found}/${row.total_expected})`}</td>
              <td>{profiles.find(account => account.id === row.created_by)?.full_name
                || profiles.find(account => account.id === row.created_by)?.email
                || row.created_by}</td>
              <td><button className="btn danger" onClick={() => deleteOpnameSession(row)} disabled={busy}>Hapus sesi</button></td>
            </tr>)}
              {!adminSessionHistory.length && <tr><td colSpan={7} className="empty">Belum ada riwayat sesi opname.</td></tr>}
            </tbody></table></div>
        </section>}

        {profile?.role === "tsh" && <>
          <section className="card tsh-dashboard">
            <div className="section-head">
              <div><h2>Dashboard analisis seluruh sesi</h2>
                <p className="hint">Analisis sesi 12 bulan terakhir. Minggu dihitung Senin–Minggu berdasarkan waktu Jakarta; dashboard diperbarui setiap 20 detik.</p></div>
              <button className="btn alt" onClick={loadStoreOverview} disabled={storeOverviewHistoryLoading}>
                {storeOverviewHistoryLoading ? "Memuat..." : "Perbarui"}
              </button>
            </div>
            {storeOverviewHistoryError && <div className="status bad" role="alert">
              Gagal memuat analisis riwayat: {storeOverviewHistoryError}. Pastikan migrasi dashboard riwayat TSH sudah dijalankan.
            </div>}
            <div className="tsh-kpis">
              <article className="tsh-kpi"><span>Sesi tersimpan</span><strong>{storeOverviewHistorySummary.sessionCount}</strong></article>
              <article className="tsh-kpi"><span>Toko dengan riwayat</span><strong>{storeOverviewHistorySummary.storeCount}</strong></article>
              <article className="tsh-kpi"><span>Selesai 100%</span><strong>{storeOverviewHistorySummary.completedCount}</strong></article>
              <article className="tsh-kpi"><span>Sedang SO</span><strong>{storeOverviewHistorySummary.activeCount}</strong></article>
              <article className="tsh-kpi"><span>Belum lengkap</span><strong>{storeOverviewHistorySummary.incompleteCount}</strong></article>
              <article className="tsh-kpi"><span>Toko belum mulai</span>
                <strong>{storeOverview.filter(row => row.status === "not_started").length}</strong></article>
              <article className="tsh-kpi tsh-kpi-progress">
                <span>Progress hitung seluruh sesi</span>
                <strong>{storeOverviewHistorySummary.progressPercent}%</strong>
                <div className="tsh-progress-track">
                  <span style={{ width: `${storeOverviewHistorySummary.progressPercent}%` }} />
                </div>
                <small>{storeOverviewHistorySummary.totalFound.toLocaleString("id-ID")} / {storeOverviewHistorySummary.totalExpected.toLocaleString("id-ID")} unit</small>
              </article>
            </div>

            <div className="tsh-analysis-grid">
              <div className="tsh-analysis-panel">
                <h3>Tren sesi per minggu</h3>
                {storeOverviewHistoryTrend.length ? <div className="tsh-trend-list">
                  {storeOverviewHistoryTrend.map(point => {
                    const followUpCount = point.sessionCount - point.completedCount;
                    const weekLabel = new Date(`${point.weekStart}T00:00:00Z`).toLocaleDateString("id-ID", {
                      day: "numeric", month: "short", timeZone: "UTC"
                    });
                    return <div className="tsh-trend-row" key={point.weekStart}>
                      <div className="tsh-trend-heading"><span>Minggu {weekLabel}</span><b>{point.sessionCount} sesi</b></div>
                      <div className="tsh-trend-scale" style={{ width: `${point.sessionCount / maxStoreOverviewWeekSessions * 100}%` }}>
                        <span className="tsh-trend-complete" style={{ width: `${point.completedCount / point.sessionCount * 100}%` }} />
                        <span className="tsh-trend-followup" style={{ width: `${followUpCount / point.sessionCount * 100}%` }} />
                      </div>
                      <small>{point.completedCount} selesai · {followUpCount} perlu tindak lanjut</small>
                    </div>;
                  })}
                  <div className="tsh-chart-legend"><span><i className="complete" />Selesai</span><span><i className="followup" />Aktif / belum lengkap</span></div>
                </div> : <p className="empty">Belum ada sesi untuk ditampilkan pada tren.</p>}
              </div>
              <div className="tsh-analysis-panel">
                <h3>Rekap akumulasi seluruh sesi</h3>
                <div className="tsh-variance-list">
                  <div><span>Stok sistem pada sesi</span><b>{storeOverviewHistorySummary.totalExpected.toLocaleString("id-ID")}</b></div>
                  <div><span>Terhitung fisik</span><b>{storeOverviewHistorySummary.totalFound.toLocaleString("id-ID")}</b></div>
                  <div className="attention"><span>Kurang tercatat</span><b>{storeOverviewHistorySummary.totalMissing.toLocaleString("id-ID")}</b></div>
                  <div className="attention"><span>Barang non-IMEI belum dihitung</span><b>{storeOverviewHistorySummary.totalUncountedNonImei.toLocaleString("id-ID")}</b></div>
                  <div><span>Lebih tercatat</span><b>{storeOverviewHistorySummary.totalSurplus.toLocaleString("id-ID")}</b></div>
                </div>
                <p className="tsh-footnote">Angka stok dan selisih dijumlahkan lintas sesi; stok yang dihitung ulang di sesi berbeda dapat terhitung kembali.</p>
              </div>
            </div>
          </section>

          <section className="card">
            <div className="section-head"><div><h2>Laporan toko yang melakukan SO per minggu</h2>
              <p className="hint">Pilih bulan untuk melihat nama toko yang memulai sesi pada setiap minggu kalender Senin–Minggu. Minggu yang melintasi bulan dikelompokkan menurut bulan tanggal mulai sesi.</p></div>
              <div className="field tsh-month-filter"><label htmlFor="tsh-report-month">Bulan laporan</label>
                <select id="tsh-report-month" value={selectedStoreOverviewReportMonth}
                  onChange={event => setTshReportMonth(event.target.value)} disabled={!storeOverviewReportMonths.length}>
                  {storeOverviewReportMonths.map(month => <option key={month} value={month}>{formatMonthLabel(month)}</option>)}
                  {!storeOverviewReportMonths.length && <option value="">Belum ada data</option>}
                </select>
              </div></div>
            {selectedStoreOverviewWeeklyReports.length ? <div className="tsh-week-report-list">
              {selectedStoreOverviewWeeklyReports.map(report => <article className="tsh-week-report" key={`${report.monthKey}-${report.weekStart}`}>
                <div className="tsh-week-report-heading">
                  <div><h3>Minggu {formatWeekRange(report.weekStart, report.weekEnd)}</h3>
                    <p>{report.stores.length} toko · {report.sessionCount} sesi</p></div>
                </div>
                <ul className="tsh-week-store-list">
                  {report.stores.map(store => <li key={store.store_id}>
                    <div className="tsh-week-store-name"><strong>{store.store_name}</strong><small>{store.store_id} · {store.sessionCount} sesi</small></div>
                    <div className="tsh-week-store-status">
                      {store.completedCount > 0 && <span className="pill ok">{store.completedCount} selesai</span>}
                      {store.activeCount > 0 && <span className="pill missing">{store.activeCount} aktif</span>}
                      {store.incompleteCount > 0 && <span className="pill missing">{store.incompleteCount} belum lengkap</span>}
                    </div>
                  </li>)}
                </ul>
              </article>)}
            </div> : <p className="empty">
              {storeOverviewHistoryLoading ? "Memuat laporan mingguan..." : "Belum ada sesi pada bulan ini."}
            </p>}
          </section>

          <section className="card">
            <div className="section-head"><div><h2>Riwayat seluruh sesi</h2>
              <p className="hint">Rincian laporan per sesi opname, dari yang terbaru. Gunakan pencarian atau filter status untuk analisis.</p></div>
              <span className="report-total">Ditampilkan <b>{filteredStoreOverviewHistory.length}</b> dari <b>{storeOverviewHistory.length}</b> sesi</span></div>
            <div className="tsh-history-filters">
              <input aria-label="Cari toko atau sesi" value={tshHistorySearch} onChange={event => setTshHistorySearch(event.target.value)} placeholder="Cari nama toko atau sesi" />
              <select aria-label="Filter status sesi" value={tshHistoryStatus} onChange={event => setTshHistoryStatus(event.target.value as "all" | "active" | "closed")}>
                <option value="all">Semua status</option><option value="active">Sedang SO</option><option value="closed">Sesi ditutup</option>
              </select>
            </div>
            <div className="table-wrap"><table><thead><tr><th>Mulai</th><th>Toko</th><th>Sesi</th><th>Status</th><th>Stok sistem</th><th>Fisik</th><th>Progress</th><th>Kurang</th><th>Belum dihitung</th><th>Lebih</th></tr></thead>
              <tbody>{filteredStoreOverviewHistory.map(row => {
                const rowProgress = row.total_expected
                  ? Math.min(Math.round(row.total_found / row.total_expected * 100), 100)
                  : 0;
                const completed = row.status === "closed" && !isStoreOverviewIncomplete(row);
                return <tr key={row.session_id}>
                  <td>{new Date(row.started_at).toLocaleString("id-ID")}</td><td>{row.store_name}</td><td>{row.session_name}</td>
                  <td><span className={`pill ${completed ? "ok" : "missing"}`}>{storeOverviewStatusLabel(row)}</span></td>
                  <td>{row.total_expected.toLocaleString("id-ID")}</td><td>{row.total_found.toLocaleString("id-ID")}</td>
                  <td><div className="tsh-row-progress"><span>{rowProgress}%</span><div className="tsh-progress-track"><span style={{ width: `${rowProgress}%` }} /></div></div></td>
                  <td>{row.total_missing.toLocaleString("id-ID")}</td><td>{row.total_uncounted_non_imei.toLocaleString("id-ID")}</td>
                  <td>{row.total_surplus.toLocaleString("id-ID")}</td>
                </tr>;
              })}
                {!filteredStoreOverviewHistory.length && <tr><td colSpan={10} className="empty">
                  {storeOverviewHistoryLoading ? "Memuat riwayat sesi..." : storeOverviewHistoryError ? "Riwayat tidak tersedia." : "Tidak ada sesi yang sesuai dengan filter."}
                </td></tr>}
              </tbody></table></div>
          </section>

          <section className="card">
            <div className="section-head"><div><h2>Status terbaru per toko</h2>
              <p className="hint">Menampilkan sesi terakhir tiap toko; toko yang belum mulai atau belum selesai berada di urutan atas.</p></div></div>
            <div className="table-wrap"><table><thead><tr><th>Toko</th><th>Status SO</th><th>Sesi</th><th>Stok sistem</th><th>Fisik</th><th>Kurang</th><th>Belum dihitung</th><th>Lebih</th></tr></thead>
              <tbody>{storeOverview.map(row => <tr key={row.store_id}><td>{row.store_name}</td>
                <td><span className={`pill ${isStoreOverviewIncomplete(row) ? "missing" : "ok"}`}>{storeOverviewStatusLabel(row)}</span></td>
                <td>{row.session_name || "-"}</td><td>{row.total_expected.toLocaleString("id-ID")}</td><td>{row.total_found.toLocaleString("id-ID")}</td>
                <td>{row.status === "not_started" ? "-" : row.total_missing.toLocaleString("id-ID")}</td>
                <td>{row.status === "not_started" ? "-" : row.total_uncounted_non_imei.toLocaleString("id-ID")}</td>
                <td>{row.status === "not_started" ? "-" : row.total_surplus.toLocaleString("id-ID")}</td></tr>)}
                {!storeOverview.length && <tr><td colSpan={8} className="empty">Belum ada data toko.</td></tr>}
              </tbody></table></div>
          </section>
        </>}

        {(profile?.role === "store_leader" || profile?.role === "staff") && <>
        <section className="card">
          <div className="section-head">
            <h2><Upload size={17} /> 1. Daftar stok sistem</h2>
            {profile?.role === "store_leader" && <button className="btn danger" onClick={() => void deleteStoreStock()}
              disabled={!storeId || busy || !!activeSession || historyLoading || !historyReady
                || history.some(row => !isOpnameComplete(row)) || (!stock.length && !nonImeiStock.length)}>
              <Trash2 size={15} /> Hapus master stok
            </button>}
          </div>
          <div className="row">
            <div className="field"><label>Toko aktif</label><select value={storeId} onChange={event => setStoreId(event.target.value)} disabled={!!activeSession}>
              {!storeId && <option value="">Pilih toko yang ditetapkan</option>}
              {stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}
            </select></div>
            {profile?.role === "store_leader" && <div className="field wide"><label>Upload CSV / Excel <span>(Template opname atau CSV IMEI)</span></label><input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={event => {
              const file = event.target.files?.[0];
              if (file) void importStockFile(file);
              event.currentTarget.value = "";
            }} disabled={!!activeSession || busy || !storeId || historyLoading || !historyReady
              || history.some(row => !isOpnameComplete(row))} /></div>}
          </div>
          <p className="hint">
            {profile?.role === "staff"
              ? "Karyawan dapat melakukan scan dan melihat riwayat sesi pada toko yang ditetapkan."
              : "File stok baru hanya dapat diunggah atau master stok dihapus setelah semua opname sebelumnya selesai 100%. Seluruh daftar dimuat, termasuk jika melebihi 1.000 baris. File unggahan lama di toko akan dihapus setelah file baru berhasil diimpor; riwayat dan snapshot sesi tetap tersimpan. Template Excel membaca serial dengan prioritas ManufSerialNumber, SN Fisik, lalu Serial Number."}
          </p>
          {!activeSession && message.text !== "Siap digunakan." && (
            <div className={`status ${message.type}`} role="status" aria-live="polite">{message.text}</div>
          )}
          {!storeId && <p className="status bad">Akun belum ditetapkan ke toko. Minta Super Admin memilihkan toko untuk profil Anda.</p>}
        </section>

        <section className="card">
          <h2><Store size={17} /> 2. Sesi opname</h2>
          <div className="row">
            <div className="field wide"><label>Nama sesi</label><input value={sessionName} onChange={event => setSessionName(event.target.value)} placeholder="Contoh: Opname akhir bulan" disabled={!!activeSession} /></div>
            {!activeSession && profile?.role === "store_leader"
              ? <button className="btn primary" onClick={startSession} disabled={!storeId || (!stock.length && !nonImeiStock.length) || busy}>Mulai sesi</button>
              : activeSession && activeSession.created_by === session.user.id && profile?.role === "store_leader"
                ? <button className="btn danger" onClick={finishSession} disabled={busy}>Simpan & tutup sesi</button>
                : activeSession ? <button className="btn alt" disabled>Sesi aktif — Anda dapat scan</button>
                  : <button className="btn alt" disabled>Hanya Store Leader dapat memulai sesi</button>}
          </div>
          <p className="session-state">{activeSession
            ? `Sesi aktif: ${activeSession.name} — perangkat lain dapat scan secara realtime.`
            : hasClosedSessionHistory
              ? "Sesi sebelumnya sudah ditutup dan tersimpan di riwayat."
              : "Belum ada sesi aktif."}</p>
          {!activeSession && profile?.role === "store_leader" && (
            <p className="hint">{!storeId
              ? "Akun belum terhubung ke toko. Minta Super Admin menetapkan toko."
              : !stock.length && !nonImeiStock.length
                ? "Impor atau muat master stok terlebih dahulu. Tombol Mulai sesi akan aktif setelah stok tersedia."
                : "Klik Mulai sesi untuk mengaktifkan scan kamera dan input IMEI."}</p>
          )}
        </section>

        {showSessionWorkspace ? <>
        <div className="stats">
            <button type="button" className="stat stat-button" aria-label={`Tampilkan seluruh ${stock.length} IMEI`} onClick={() => focusStockList("all")}><span>Total IMEI</span><b>{stock.length}</b></button>
            <button type="button" className="stat stat-button" aria-label={`Tampilkan ${foundCount} IMEI ditemukan`} onClick={() => focusStockList("found")}><span>IMEI ditemukan</span><b>{foundCount}</b></button>
            <button type="button" className="stat stat-button" aria-label={`Tampilkan ${stock.length - foundCount} IMEI belum ditemukan`} onClick={() => focusStockList("missing")}><span>IMEI belum</span><b>{stock.length - foundCount}</b></button>
            <button type="button" className="stat stat-button" aria-label={`Tampilkan ${duplicates} scan duplikat`} onClick={focusDuplicateScans}><span>Duplikat</span><b>{duplicates}</b></button>
            <button type="button" className="stat stat-button" aria-label={`Tampilkan daftar stok dan progress ${progress} persen`} onClick={() => focusStockList("all")}><span>Progress</span><b>{progress}%</b><div className="progress"><div style={{ width: `${progress}%` }} /></div></button>
        </div>

        <div className="grid">
            <section className="card" id="scan-log">
              <div className="section-head"><h2><ScanLine size={17} /> 3. Scan IMEI</h2>
                {scanEventFilter === "duplicate" && <button className="btn alt" onClick={() => setScanEventFilter("all")}>Hapus filter duplikat</button>}
              </div>
            <div className="row scan-actions">
              <button className="btn primary" onClick={startCamera} disabled={!activeSession}><Camera size={16} /> Kamera HP</button>
              <button className="btn alt" onClick={stopCamera}>Matikan kamera</button>
            </div>
            <div id="reader" />
            <div className={`status scan-status ${message.type}`} role="status" aria-live="polite">{message.text}</div>
            <label className="manual-label">Input manual / scanner USB</label>
            <div className="row">
              <div className="field wide"><input ref={inputRef} value={imei} onChange={event => setImei(event.target.value)}
                onKeyDown={event => { if (event.key === "Enter") { recordScan(imei, "Manual / USB"); setImei(""); } }}
                placeholder="Ketik atau scan IMEI" disabled={!activeSession} /></div>
              <button className="btn primary" onClick={() => { recordScan(imei, "Manual / USB"); setImei(""); }} disabled={!activeSession}>Cek IMEI</button>
            </div>
            <p className="hint">{activeSession
              ? "Klik Kamera HP untuk mulai scan. Barcode dan QR dibaca di seluruh area kamera, tidak harus di tengah. Kode yang tidak ada di stok hanya menampilkan notifikasi dan tidak masuk riwayat."
              : "Kamera belum aktif karena belum ada sesi opname. Store Leader perlu memuat stok lalu memulai sesi pada bagian 2; setelah itu tombol Kamera HP dapat digunakan."}</p>
            <div className="table-wrap scan-log"><table><thead><tr><th>Waktu</th><th>IMEI</th><th>Hasil</th><th>Karyawan</th></tr></thead>
              <tbody>{filteredScanEvents.map(event => <tr key={event.id}><td>{new Date(event.scanned_at).toLocaleTimeString("id-ID")}</td><td className="mono">{event.imei}</td>
                <td><span className={`pill ${event.result === "found" ? "ok" : "missing"}`}>{event.result === "found" ? "Terdaftar" : event.result === "duplicate" ? "Duplikat" : "Tidak terdaftar"}</span></td>
                <td>{event.scanned_by_name || "Karyawan"}</td></tr>)}
                {!filteredScanEvents.length && <tr><td colSpan={4} className="empty">{scanEventFilter === "duplicate" ? "Tidak ada scan duplikat pada sesi ini." : "Log scan sesi ini tampil di sini secara realtime."}</td></tr>}
              </tbody></table></div>
          </section>

          <section className="card" id="imei-list">
            <div className="section-head"><h2>4. Daftar IMEI</h2><button className="btn alt" onClick={exportResultsWorkbook} disabled={!stock.length}><Download size={15} /> Unduh Hasil & Rekap Excel</button></div>
            <p className="hint">Daftar menampilkan IMEI yang berhasil terscan. Pilih Semua untuk melihat stok yang belum terscan.</p>
            <p className="hint">Scan duplikat tetap tersimpan di riwayat sesi, tetapi tidak dimasukkan sebagai baris hasil pada file Excel.</p>
            <div className="row filter-row">
              <select value={filter} onChange={event => setFilter(event.target.value)}><option value="all">Semua</option><option value="found">Ditemukan</option><option value="missing">Belum ditemukan</option></select>
              <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Cari IMEI / brand / tipe" />
            </div>
            <div className="table-wrap"><table><thead><tr><th>IMEI</th><th>Brand</th><th>Tipe</th><th>Status</th></tr></thead>
              <tbody>{filteredStock.map(row => <tr key={row.imei}><td className="mono"><strong>{row.imei}</strong></td><td>{row.brand}</td><td>{row.type}</td>
                <td><span className={`pill ${row.found ? "ok" : "missing"}`}>{row.found ? <><Check size={12} /> Ditemukan</> : <><XCircle size={12} /> Belum</>}</span></td></tr>)}
                {!filteredStock.length && <tr><td colSpan={4} className="empty">{filter === "found" ? "Belum ada IMEI berhasil terscan." : "Tidak ada data yang cocok."}</td></tr>}
              </tbody></table></div>
          </section>
        </div>

        <section className="card">
          <div className="section-head">
            <div><h2>5. Opname non-IMEI</h2><p className="hint">Hitung jumlah fisik per material. Stok sistem diambil dari kolom Actual Inventory. Daftar sesi aktif adalah snapshot saat sesi dimulai; perubahan master berlaku untuk sesi berikutnya.</p></div>
            <button type="button" className="btn alt" aria-expanded={!nonImeiSectionCollapsed}
              aria-controls="non-imei-opname-content"
              onClick={() => setNonImeiSectionCollapsed(collapsed => !collapsed)}>
              {nonImeiSectionCollapsed ? <><ChevronDown size={15} /> Tampilkan</> : <><ChevronUp size={15} /> Minimalkan</>}
            </button>
          </div>
          {!nonImeiSectionCollapsed && <div id="non-imei-opname-content">
            <div className="stats">
              <div className="stat"><span>Jumlah sistem</span><b>{nonImeiTotals.expected}</b></div>
              <div className="stat"><span>Jumlah fisik tercatat</span><b>{nonImeiTotals.counted}</b></div>
              <div className="stat"><span>Material dihitung</span><b>{nonImeiTotals.countedItems}/{nonImeiStock.length}</b></div>
              <div className="stat"><span>Kurang / lebih</span><b>{nonImeiTotals.missing} / {nonImeiTotals.surplus}</b></div>
            </div>
            <div className="table-wrap"><table><thead><tr><th>Material</th><th>Deskripsi</th><th>Stok sistem</th><th>Hitungan fisik</th><th>Selisih fisik - sistem</th><th>Petugas</th><th>Aksi</th></tr></thead>
              <tbody>{nonImeiStock.map(row => {
                const difference = row.counted_quantity === null ? null : row.counted_quantity - row.expected_quantity;
                return <tr key={row.material}>
                  <td className="mono"><strong>{row.material}</strong></td><td>{row.description}</td><td>{row.expected_quantity}</td>
                  <td><input aria-label={`Hitungan fisik ${row.material}`} type="number" min="0" step="any"
                    value={nonImeiDrafts[row.material] ?? (row.counted_quantity === null ? "" : String(row.counted_quantity))}
                    onChange={event => setNonImeiDrafts(drafts => ({ ...drafts, [row.material]: event.target.value }))}
                    disabled={!activeSession || busy} placeholder="Belum dihitung" /></td>
                  <td>{difference === null ? "Belum dihitung" : difference}</td><td>{row.counted_by_name || "-"}</td>
                  <td><button className="btn alt" onClick={() => saveNonImeiCount(row.material)} disabled={!activeSession || busy || !nonImeiDrafts[row.material]?.trim()}>
                    Simpan hitungan
                  </button></td>
                </tr>;
              })}
                {!nonImeiStock.length && <tr><td colSpan={7} className="empty">Belum ada master data barang non-IMEI untuk toko ini.</td></tr>}
              </tbody></table></div>
            {!activeSession && !!nonImeiStock.length && <p className="hint">Mulai sesi opname untuk memasukkan jumlah fisik.</p>}
          </div>}
        </section>
        </> : <section className="card">
          <h2>{hasClosedSessionHistory ? "Opname ditutup" : "Belum ada sesi aktif"}</h2>
          <p className="hint">{hasClosedSessionHistory
            ? "Data stok, scan, dan hitungan sesi tertutup tidak ditampilkan di halaman aktif. Untuk memperbaiki kekurangan, lanjutkan sesi dari riwayat."
            : "Data stok sesi hanya ditampilkan setelah Store Leader memulai sesi opname."}</p>
        </section>}

        <section className="card">
          <h2>Riwayat sesi toko</h2>
          <div className="table-wrap"><table><thead><tr><th>Tanggal</th><th>Nama sesi</th><th>Status</th><th>Kekurangan</th><th>Selesai</th><th>Aksi</th></tr></thead>
            <tbody>{history.map(row => {
              const missingImei = activeSession?.id === row.id
                ? Math.max(stock.length - foundCount, 0)
                : Math.max(row.total_expected - row.total_found, 0);
              const canResume = row.status === "closed"
                && (missingImei > 0 || (row.uncounted_non_imei ?? 0) > 0 || (row.missing_non_imei ?? 0) > 0);
              const isComplete = row.status === "closed"
                && missingImei === 0
                && (row.uncounted_non_imei ?? 0) === 0
                && (row.missing_non_imei ?? 0) === 0;
              return <tr key={row.id}>
                <td>{new Date(row.started_at).toLocaleString("id-ID")}</td><td>{row.name}</td>
                <td><span className={`pill ${isComplete ? "ok" : row.status === "closed" ? "missing" : ""}`}>
                  {row.status === "active" ? "Sedang berjalan" : isComplete ? "Selesai 100%" : "Belum lengkap"}
                </span></td>
                <td>{`IMEI belum ditemukan: ${missingImei}; barang non-IMEI belum dihitung: ${row.uncounted_non_imei ?? 0}; kekurangan non-IMEI: ${row.missing_non_imei ?? 0}`}</td>
                <td>{row.ended_at ? new Date(row.ended_at).toLocaleString("id-ID") : "-"}</td>
                <td>{canResume && profile?.role === "store_leader"
                  ? <button className="btn primary" onClick={() => resumeSession(row)} disabled={busy || !!activeSession}>Lanjutkan sesi</button>
                  : "-"}</td>
              </tr>;
            })}
              {!history.length && <tr><td colSpan={6} className="empty">Belum ada riwayat.</td></tr>}
            </tbody></table></div>
        </section>

        {profile?.role === "store_leader" && <section className="card">
          <div className="section-head"><div><h2>Berita acara & hasil SO</h2><p className="hint">Data berita acara diisi otomatis dari sesi tertutup. Unduh PDF atau workbook Excel untuk arsip.</p></div></div>
          <div className="row">
            <div className="field wide"><label>Sesi selesai</label><select value={exportSessionId} onChange={event => setExportSessionId(event.target.value)}>
              <option value="">Pilih sesi</option>{history.filter(row => row.status === "closed").map(row => <option key={row.id} value={row.id}>
                {row.name} — {new Date(row.started_at).toLocaleDateString("id-ID")}
              </option>)}
            </select></div>
            <div className="field"><label>Nama saksi / mengetahui</label><input value={minutesWitness} onChange={event => setMinutesWitness(event.target.value)} placeholder="Nama saksi" /></div>
            <div className="field wide"><label>Catatan berita acara</label><input value={minutesNotes} onChange={event => setMinutesNotes(event.target.value)} placeholder="Catatan hasil pemeriksaan" /></div>
            <button className="btn primary" onClick={exportOpnamePdf} disabled={busy || !history.some(row => row.id === exportSessionId && row.status === "closed")}>
              <Download size={15} /> B.A PDF
            </button>
            <button className="btn primary" onClick={exportOpnameWorkbook} disabled={busy || !history.some(row => row.id === exportSessionId && row.status === "closed")}>
              <Download size={15} /> Unduh Excel
            </button>
          </div>
        </section>}
        </>}

        {profile?.role === "super_admin" && <section className="card">
          <h2>Pengelolaan toko dan pengguna</h2>
          <form className="row admin-form" onSubmit={createStore}>
            <div className="field"><label>Kode toko baru</label><input value={newStoreId} onChange={event => setNewStoreId(event.target.value)} placeholder="BDG001" required /></div>
            <div className="field wide"><label>Nama toko</label><input value={newStoreName} onChange={event => setNewStoreName(event.target.value)} placeholder="Toko Bandung 001" required /></div>
            <button className="btn primary" disabled={busy}>Tambah toko</button>
          </form>
          <h3>Daftarkan akun Stock Opname</h3>
          <p className="hint">Super Admin mengirim undangan aktivasi email dan menetapkan role sebelum akun dapat masuk.</p>
          <form className="row admin-form" onSubmit={inviteAccount}>
            <div className="field"><label>Nama akun</label><input value={inviteName} onChange={event => setInviteName(event.target.value)} autoComplete="name" required /></div>
            <div className="field"><label>Email akun</label><input type="email" value={inviteEmail} onChange={event => setInviteEmail(event.target.value)} autoComplete="email" required /></div>
            <div className="field"><label>Toko</label><select value={inviteStoreId} onChange={event => setInviteStoreId(event.target.value)} required={inviteRole !== "tsh"} disabled={inviteRole === "tsh"}>
              <option value="">Pilih toko</option>{stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}
            </select></div>
            <div className="field"><label>Role</label><select value={inviteRole} onChange={event => {
              const value = event.target.value;
              if (value !== "tsh" && value !== "store_leader" && value !== "staff") return;
              setInviteRole(value);
              if (value === "tsh") setInviteStoreId("");
            }}>
              <option value="tsh">TSH</option><option value="store_leader">Store Leader</option><option value="staff">Karyawan</option>
            </select></div>
            <button className="btn primary" disabled={busy || (inviteRole !== "tsh" && !stores.length)}>Kirim undangan</button>
          </form>
          <h3>Impor akun dari Template_Akun.xlsx</h3>
          <p className="hint">Template berada di perangkat Anda, bukan otomatis tersedia dari website. Unduh template kosong atau template Store Leader, lalu pilih file .xlsx lokal dengan sheet DAFTAR AKUN. Toko baru akan dibuat otomatis jika CODE_STORE dan STORE_NAME diisi. Jika nama toko sama, isi CODE_STORE. Untuk TSH, kosongkan kolom toko. Password default wajib diganti saat login pertama.</p>
          <p className="hint">Toko terdaftar: {stores.length ? stores.map(store => `${store.id} — ${store.name}`).join("; ") : "belum ada; daftarkan toko terlebih dahulu."}</p>
          <div className="row admin-form">
            <button type="button" className="btn alt" onClick={downloadAccountTemplate} disabled={busy}><Download size={15} /> Unduh template kosong</button>
            <button type="button" className="btn alt" onClick={downloadStoreLeaderTemplate} disabled={busy}><Download size={15} /> Template Store Leader</button>
            <div className="field wide"><label>Pilih file template akun</label><input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={event => {
                const file = event.target.files?.[0];
                if (file) void importAccountsFile(file);
                event.currentTarget.value = "";
              }} disabled={busy} /></div>
          </div>
          {!!accountImportFailures.length && <div className="table-wrap account-failures">
            <table><thead><tr><th>Baris</th><th>Email</th><th>Hasil</th></tr></thead><tbody>
              {accountImportFailures.map((failure, index) => <tr key={`${failure.row_number}-${index}`}>
                <td>{failure.row_number}</td><td>{failure.email || "-"}</td><td>{failure.message}</td>
              </tr>)}
            </tbody></table>
          </div>}
          {message.text !== "Siap digunakan." && <div className={`status ${message.type}`} role="status" aria-live="polite">{message.text}</div>}
          <div className="table-wrap"><table><thead><tr><th>Nama / ID akun</th><th>Role</th><th>Toko</th><th>Aksi</th></tr></thead>
            <tbody>{profiles.map(row => <tr key={row.id}><td>
              <button type="button" className="link-btn account-name-link" onClick={() => void showAccountHistory(row.id)}>
                {row.full_name || row.email || row.id}
              </button><small className="sub-cell">{row.email || row.id}</small></td>
              <td><select value={row.role} onChange={event => updateProfileDraft(row.id, "role", event.target.value)} disabled={row.id === profile.id}>
                <option value="staff">Karyawan</option><option value="store_leader">Store Leader</option><option value="tsh">TSH</option><option value="super_admin">Super Admin</option></select></td>
              <td><select value={row.store_id || ""} onChange={event => updateProfileDraft(row.id, "store_id", event.target.value)} disabled={row.id === profile.id || row.role === "tsh" || row.role === "super_admin"}>
                <option value="">Tidak ditetapkan</option>{stores.map(store => <option key={store.id} value={store.id}>{store.name}</option>)}</select></td>
              <td><div className="row">
                <button className="btn alt" onClick={() => saveProfileAccess(row)} disabled={busy || row.id === profile.id}>Simpan akses</button>
                <button className="btn danger" onClick={() => void deleteAccount(row)} disabled={busy || row.id === profile.id}>Hapus akun</button>
              </div></td></tr>)}
              {!profiles.length && <tr><td colSpan={4} className="empty">Belum ada profil pengguna.</td></tr>}
            </tbody></table></div>
          {selectedHistoryAccountId && <section className="account-session-history" id="account-session-history">
            <div className="section-head"><div><h3>Riwayat SO — {profiles.find(row => row.id === selectedHistoryAccountId)?.full_name
              || profiles.find(row => row.id === selectedHistoryAccountId)?.email
              || onlineUsers.find(row => row.user_id === selectedHistoryAccountId)?.full_name
              || onlineUsers.find(row => row.user_id === selectedHistoryAccountId)?.email
              || selectedHistoryAccountId}</h3>
              <p className="hint">Menampilkan sesi yang dibuat akun ini atau yang memiliki aktivitas scan/hitungan darinya.</p></div>
              <button type="button" className="btn alt" onClick={() => void showAccountHistory(selectedHistoryAccountId)}>Tutup</button></div>
            {accountHistoryLoading ? <p className="hint">Memuat riwayat SO akun...</p> : <>
              <h4>File sumber yang diunggah</h4>
              <p className="hint">Pilih retensi untuk setiap file. Penghapusan otomatis dihitung satu bulan sejak waktu unggah.</p>
              <div className="table-wrap"><table><thead><tr><th>Nama file</th><th>Toko</th><th>Ukuran</th><th>Waktu unggah</th><th>Retensi</th><th>Aksi</th></tr></thead>
                <tbody>{selectedAccountUploads.map(file => <tr key={file.id}>
                  <td>{file.file_name}</td>
                  <td>{stores.find(store => store.id === file.store_id)?.name || file.store_id}</td>
                  <td>{file.file_size.toLocaleString("id-ID")} byte</td>
                  <td>{new Date(file.uploaded_at).toLocaleString("id-ID")}</td>
                  <td><select value={file.retention_policy} onChange={event => {
                    const value = event.target.value;
                    if (value === "manual" || value === "one_month") void setUploadedFileRetention(file, value);
                  }} disabled={busy}>
                    <option value="manual">Hapus manual oleh Admin</option>
                    <option value="one_month">Hapus 1 bulan setelah unggah</option>
                  </select>
                    {file.expires_at && <small className="sub-cell">Dihapus setelah {new Date(file.expires_at).toLocaleString("id-ID")}</small>}
                  </td>
                  <td><button className="btn danger" onClick={() => void deleteUploadedFile(file)} disabled={busy}>Hapus file</button></td>
                </tr>)}
                  {!selectedAccountUploads.length && <tr><td colSpan={6} className="empty">Akun ini belum mengunggah file.</td></tr>}
                </tbody></table></div>
              <p className="hint">Menghapus sesi akan menghapus seluruh data dan riwayat scan sesi tersebut, termasuk aktivitas pengguna lain.</p>
              <div className="table-wrap"><table><thead><tr><th>Tanggal mulai</th><th>Toko</th><th>Nama sesi</th><th>Status</th><th>IMEI belum ditemukan</th><th>Aksi</th></tr></thead>
                <tbody>{selectedAccountSessions.map(row => <tr key={row.id}>
                  <td>{new Date(row.started_at).toLocaleString("id-ID")}</td>
                  <td>{stores.find(store => store.id === row.store_id)?.name || row.store_id}</td>
                  <td>{row.name}</td><td>{row.status === "active" ? "Aktif" : "Riwayat"}</td>
                  <td>{row.status === "active" ? "—" : Math.max(row.total_expected - row.total_found, 0)}</td>
                  <td><button className="btn danger" onClick={() => deleteOpnameSession(row)} disabled={busy}>Hapus sesi</button></td>
                </tr>)}
                  {!selectedAccountSessions.length && <tr><td colSpan={6} className="empty">Akun ini belum memiliki riwayat SO.</td></tr>}
                </tbody></table></div>
            </>}
          </section>}
        </section>}
      </main>
    </>
  );
}
