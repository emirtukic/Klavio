// Generisanje PDF fakture (jsPDF) - dijeli se između my-invoices i platform-invoices stranica.
// Potrebno je prije ovog fajla učitati jspdf i jspdf-autotable.

let _klavioLogoCache = null;
async function _loadKlavioLogo() {
  if (_klavioLogoCache !== null) return _klavioLogoCache;
  try {
    // klavio-logo.png je puni wordmark sa BIJELIM tekstom (za tamne pozadine, npr. endcard reklame) -
    // na bijeloj fakturi tekst "KLAVIO" bi bio nevidljiv, zato koristimo samo kvadratnu ikonicu (favicon).
    const res = await fetch('/assets/img/favicon-192.png');
    const blob = await res.blob();
    _klavioLogoCache = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch (e) { _klavioLogoCache = false; }
  return _klavioLogoCache;
}

// jsPDF-ov ugrađeni 'helvetica' font ne sadrži č/ć/š/ž/đ (prikazuju se kao prazno polje i
// razvlače razmak oko sebe) - zato ubacujemo NotoSans (sadrži latin-extended) kao pravi font fajl.
let _notoSansCache = null;
async function _loadNotoSansFonts() {
  if (_notoSansCache !== null) return _notoSansCache;
  try {
    const toB64 = async (url) => {
      const res = await fetch(url);
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return btoa(binary);
    };
    const [regular, bold] = await Promise.all([
      toB64('/assets/fonts/NotoSans-Regular.ttf'),
      toB64('/assets/fonts/NotoSans-Bold.ttf'),
    ]);
    _notoSansCache = { regular, bold };
  } catch (e) { _notoSansCache = false; }
  return _notoSansCache;
}

const INV_STATUS_LABEL = { paid: 'PLAĆENO', unpaid: 'NEPLAĆENO', overdue: 'U KAŠNJENJU', cancelled: 'STORNIRANO' };
// Mekši "chip" izgled (svijetla pozadina + obojen tekst) umjesto pune zasićene boje - mirniji, profesionalniji dojam.
const INV_STATUS_BG = { paid: [220,252,231], unpaid: [254,243,199], overdue: [254,226,226], cancelled: [241,245,249] };
const INV_STATUS_FG = { paid: [21,128,61],  unpaid: [161,98,7],   overdue: [185,28,28],  cancelled: [71,85,105] };

async function downloadInvoicePDF(invoice, club) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const M = 16;
  const fmt  = n => parseFloat(n || 0).toFixed(2) + ' KM';
  const fmtD = d => d ? new Date(d).toLocaleDateString('bs-BA') : '-';
  const clubName = (club && club.name) || invoice.club_name || '-';
  const clubCity = (club && club.city) || invoice.city || '';

  const notoFonts = await _loadNotoSansFonts();
  if (notoFonts) {
    doc.addFileToVFS('NotoSans-Regular.ttf', notoFonts.regular);
    doc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
    doc.addFileToVFS('NotoSans-Bold.ttf', notoFonts.bold);
    doc.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');
  }
  const FONT = notoFonts ? 'NotoSans' : 'helvetica';

  const logo = await _loadKlavioLogo();
  if (logo) doc.addImage(logo, 'PNG', M, 14, 9, 9);
  const headX = M + (logo ? 12 : 0);
  doc.setFont(FONT, 'bold'); doc.setFontSize(11); doc.setTextColor(30,41,59);
  doc.text('KLAVIO', headX, 19);
  doc.setFont(FONT, 'normal'); doc.setFontSize(7); doc.setTextColor(100,116,139);
  doc.text('klavioclub.com  ·  info@klavioclub.com', headX, 23.2);

  doc.setFont(FONT, 'bold'); doc.setFontSize(15); doc.setTextColor(30,41,59);
  doc.text('FAKTURA', pageW - M, 18.5, { align: 'right' });
  doc.setFont(FONT, 'normal'); doc.setFontSize(8); doc.setTextColor(71,85,105);
  doc.text('Br. ' + (invoice.invoice_number || '-'), pageW - M, 23, { align: 'right' });

  doc.setDrawColor(226,232,240); doc.setLineWidth(0.3);
  doc.line(M, 29, pageW - M, 29);

  let y = 37;
  const col2 = pageW / 2 + 5;
  doc.setFont(FONT, 'bold'); doc.setFontSize(7); doc.setTextColor(148,163,184);
  doc.text('IZDAVALAC', M, y);
  doc.text('ZA', col2, y);

  y += 4.6;
  doc.setFont(FONT, 'bold'); doc.setFontSize(9); doc.setTextColor(30,41,59);
  doc.text('Klavio', M, y);
  doc.text(clubName, col2, y);

  y += 4.4;
  doc.setFont(FONT, 'normal'); doc.setFontSize(7.5); doc.setTextColor(71,85,105);
  doc.text('info@klavioclub.com', M, y);
  if (clubCity) doc.text(clubCity, col2, y);

  y += 11;
  const metaRows = [
    ['Datum izdavanja', fmtD(invoice.created_at)],
    ['Rok plaćanja', fmtD(invoice.due_date)],
    ['Period obračuna', invoice.period_start ? (fmtD(invoice.period_start) + ' - ' + fmtD(invoice.period_end)) : '-'],
  ];
  metaRows.forEach(([label, val], i) => {
    const yy = y + i * 4.6;
    doc.setFont(FONT, 'normal'); doc.setFontSize(7.5); doc.setTextColor(148,163,184);
    doc.text(label, M, yy);
    doc.setFont(FONT, 'bold'); doc.setTextColor(30,41,59);
    doc.text(val, M + 30, yy);
  });

  const stBg = INV_STATUS_BG[invoice.status] || [241,245,249];
  const stFg = INV_STATUS_FG[invoice.status] || [71,85,105];
  const stLabel = INV_STATUS_LABEL[invoice.status] || String(invoice.status || '').toUpperCase();
  doc.setFont(FONT, 'bold'); doc.setFontSize(7.5);
  const badgeW = doc.getTextWidth(stLabel) + 11;
  const badgeH = 6.4;
  const badgeX = pageW - M - badgeW;
  const badgeY = y - 4.4;
  doc.setFillColor(stBg[0], stBg[1], stBg[2]);
  doc.roundedRect(badgeX, badgeY, badgeW, badgeH, badgeH / 2, badgeH / 2, 'F');
  doc.setFillColor(stFg[0], stFg[1], stFg[2]);
  doc.circle(badgeX + 4, badgeY + badgeH / 2, 0.9, 'F');
  doc.setTextColor(stFg[0], stFg[1], stFg[2]);
  doc.text(stLabel, badgeX + 6.5, y, { align: 'left' });

  y += 16;
  const desc = (invoice.notes && invoice.notes.trim())
    ? invoice.notes.trim()
    : 'Klavio pretplata' + (invoice.period_start ? ` (${fmtD(invoice.period_start)} - ${fmtD(invoice.period_end)})` : '');

  doc.autoTable({
    startY: y,
    head: [['Opis', 'Iznos']],
    body: [[desc, fmt(invoice.amount)]],
    styles: { font: FONT, fontSize: 8, cellPadding: 3, lineColor: [226,232,240], lineWidth: 0.15 },
    headStyles: { font: FONT, fillColor: [30,41,59], textColor: 255, fontStyle: 'bold', fontSize: 7.5 },
    columnStyles: { 1: { halign: 'right', cellWidth: 28 } },
    margin: { left: M, right: M },
  });

  let ty = doc.lastAutoTable.finalY + 7;
  doc.setDrawColor(226,232,240); doc.setLineWidth(0.25);
  doc.line(pageW - M - 55, ty, pageW - M, ty);
  ty += 5.5;
  doc.setFont(FONT, 'normal'); doc.setFontSize(8); doc.setTextColor(71,85,105);
  doc.text('UKUPNO', pageW - M - 55, ty);
  doc.setFont(FONT, 'bold'); doc.setFontSize(10.5); doc.setTextColor(37,99,235);
  doc.text(fmt(invoice.amount), pageW - M, ty, { align: 'right' });

  ty += 5.5;
  doc.setFont(FONT, 'normal'); doc.setFontSize(7);
  if (invoice.status === 'paid' && invoice.paid_date) {
    doc.setTextColor(22,163,74);
    doc.text('Plaćeno ' + fmtD(invoice.paid_date), pageW - M, ty, { align: 'right' });
  } else {
    doc.setTextColor(148,163,184);
    doc.text('Za uplatu kontaktirati info@klavioclub.com', pageW - M, ty, { align: 'right' });
  }

  const totalPages = doc.internal.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(226,232,240); doc.setLineWidth(0.25);
    doc.line(M, pageH - 14, pageW - M, pageH - 14);
    doc.setFont(FONT, 'normal'); doc.setFontSize(6.5); doc.setTextColor(148,163,184);
    doc.text('Klavio · info@klavioclub.com · klavioclub.com', M, pageH - 10);
    doc.text(`Faktura ${invoice.invoice_number || ''} · Stranica ${i}/${totalPages}`, pageW - M, pageH - 10, { align: 'right' });
  }

  const filename = `faktura-${(invoice.invoice_number || 'klavio').replace(/[^a-z0-9-]/gi, '_')}.pdf`;

  // doc.save() oslanja se na <a download> koji mobilni Safari ignoriše - umjesto naziva fajla
  // prikaže sirov blob: link. Web Share API prenosi File objekat sa pravim imenom, pa iOS
  // Share Sheet (i "Sačuvaj u Files") prikazuje ispravan naziv.
  try {
    const blob = doc.output('blob');
    const file = new File([blob], filename, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      // samo 'files' - dodavanje 'title'/'text' uz fajl navede iOS da prikaže 2 odvojene stavke u Share Sheetu
      await navigator.share({ files: [file] });
      if (typeof showToast === 'function') showToast('PDF spreman', 'success');
      return;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return; // korisnik otkazao share sheet
    // bilo šta drugo (npr. istekla user-activation) - nastavi na klasično preuzimanje ispod
  }

  doc.save(filename);
  if (typeof showToast === 'function') showToast('PDF preuzet', 'success');
}
