// Sadržaj default outreach maila (za nove leadove u super admin "Outreach"
// sekciji) i Emirov HTML potpis koji se kači na svaki outreach mail.
// Ovo je odvojeno od email_templates/emailTemplateStore.js sistema - taj je
// za automatske mailove postojećim korisnicima/klubovima, ovo je jednostavan
// plain-ish poslovni mail za prvi kontakt sa potencijalnim klubom.

const DEFAULT_SUBJECT = 'Besplatna aplikacija za vođenje kluba - {{klub}}';

const DEFAULT_BODY = `Poštovani,<br><br>
Primijetili smo da {{klub}} radi sa mlađim selekcijama, pa smo pomislili da bi vam Klavio mogao olakšati posao.<br><br>
Klavio je aplikacija namijenjena fudbalskim klubovima za lakše vođenje treninga, utakmica, članarina i komunikacije sa igračima/roditeljima - sve na jednom mjestu, umjesto kroz Viber grupe i Excel tabele.<br><br>
Za manje klubove aplikacija je trenutno besplatna. Rado bismo vam za 10-ak minuta pokazali kako radi, bez ikakve obaveze - ako vam bude od koristi, super, ako ne, bar ćete znati da postoji opcija za kasnije.<br><br>
Javite nam se kad vam odgovara, možemo zakazati kratak poziv ili doći lično.<br><br>
Srdačan pozdrav,<br>
Klavio tim`;

const SIGNATURE_HTML = `
<table cellpadding="0" cellspacing="0" style="font-family:Arial,sans-serif;margin-top:8px;">
  <tr>
    <td style="padding-right:12px;vertical-align:top;">
      <img src="https://klavioclub.com/assets/img/favicon-192.png" width="40" height="40" alt="Klavio" style="display:block;border-radius:8px;">
    </td>
    <td style="vertical-align:top;">
      <div style="font-weight:700;font-size:15px;color:#111;">Emir Tukić</div>
      <div style="font-size:13px;color:#2563eb;font-weight:600;">Menadžment fudbalskog kluba</div>
      <div style="font-size:13px;color:#555;">
        <a href="mailto:info@klavioclub.com" style="color:#555;text-decoration:none;">info@klavioclub.com</a>
        -
        <a href="https://klavioclub.com" style="color:#555;text-decoration:none;">klavioclub.com</a>
      </div>
    </td>
  </tr>
</table>`;

module.exports = { DEFAULT_SUBJECT, DEFAULT_BODY, SIGNATURE_HTML };
