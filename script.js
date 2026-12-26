// script.js (v6.7 - 6-cycli fit, uitslagcorrectie, korte twistweight-periodes)

// --- Machine Geometrie & Fysica Constanten ---
// Afstand buttcap-aanslag tot rotatie-as hangt af van de gemonteerde rackethouder (instelbaar in Settings)
// axisMm: buttcap-aanslag tot as. rodSeatMm: begin van de kalibratiestaaf t.o.v. de as (+ = racketzijde).
const HOLDERS = {
    v4: { axisMm: 90.5, rodSeatMm: 17.5 },
    v5: { axisMm: 100.0, rodSeatMm: 17.5 },
    v6: { axisMm: 100.0, rodSeatMm: -40.0 } // klemhouder: staaf ligt in dezelfde V als het racket
};
let holderId = localStorage.getItem('racket_holder');
if (!Object.hasOwn(HOLDERS, holderId)) holderId = 'v4';
let machineAxisMm = HOLDERS[holderId].axisMm;
const STANDARD_AXIS_CM = 10.0; // 100.0 mm industriestandaard

const PREP_DURATION_SEC = 3.0;        // 3 seconden aftellen om racket tegen vaste aanslag te houden
const MONITOR_TIMEOUT_SEC = 10.0;     // Max wachttijd na aftellen tot daadwerkelijk loslaten
const RECORD_DURATION_SEC = 8.0;      // Max opnameduur na loslaten (stopt eerder zodra 6 schone cycli binnen zijn)
const WAIT_DURATION_SEC = 2.5;        // Korte rusttijd na meting

// --- v6.5 Gyroscoop Signaalverwerking Constanten ---
const PEAK_THRESHOLD = 0.25;          // Hysteresis drempelwaarde (rad/s) tegen stilstand-ruis
const RELEASE_MOTION_THRESHOLD = 0.45;// Drempel (rad/s) waarop het monitoren overschakelt naar meten
const SETTLING_CROSSINGS_TO_SKIP = 2; // Sla de eerste 2 nuldoorgangen (1 volledige cyclus) over na loslaten
const TARGET_CLEAN_CYCLES = 6;        // Meet 6 schone volledige cycli (optimaal vóór sterke uitdemping)
const TARGET_CLEAN_CROSSINGS = TARGET_CLEAN_CYCLES * 2 + 1; // 13 nuldoorgangen = 6 volledige periodes
const ZERO_CROSS_WINDOW_MS = 30.0;    // +/- 30 ms venster voor initiële OLS nuldoorgangsschatting
const POST_CROSSING_BUFFER_MS = 60.0; // Extra opnamebuffer na laatste nuldoorgang
const ENABLE_DAMPING_CORRECTION = true; // Analytische omrekening van gedempte naar ongedempte periode T_0

// Kortste toegestane periode: twistweight zit bij κ ≈ 2.8 rond 0.14-0.18 s,
// de lege houder met telefoon (controle van I₀) rond 0.07-0.11 s
const MIN_PERIOD_SEC = 0.065;
const MAX_PERIOD_SEC = 3.0;

// Uitslagcorrectie: de trekveren staan haaks op de arm, waardoor de machine bij grotere uitslag
// iets slapper wordt: koppel ≈ κ·θ·(1 - SPRING_SOFTENING·θ²). De periode wordt omgerekend naar uitslag 0.
// Waarde volgt uit de veergeometrie in CAD v4 (arm 29 mm, veer 42 mm + 7 mm voorspanning).
const SPRING_SOFTENING = 0.61;        // 1/rad²

// Drempels voor buitenbeentje-markering in de meetlijst
const FIT_WARNING_THRESHOLD = 0.025;  // Markeer als buitenbeentje bij Fit > 2.5%
const OUTLIER_SW_DIFF_THRESHOLD = 1.5;// Markeer als buitenbeentje bij > 1.5 kg·cm² afwijking t.o.v. mediaan

// Standaardwaarden: kalibratie van 9 december 2026 met houder v4
const DEFAULT_KAPPA = 2.7877;
const DEFAULT_I0 = 0.00038;

function parseNumInput(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const parsed = parseFloat(String(val).replace(',', '.'));
    return isNaN(parsed) ? fallback : parsed;
}

let savedKappaStorage = parseNumInput(localStorage.getItem('cal_kappa'), DEFAULT_KAPPA);
// Als de oude fabrieksstandaard (1.471) nog per ongeluk in storage stond, herstel naar de standaardwaarde
if (Math.abs(savedKappaStorage - 1.471) < 0.001) {
    savedKappaStorage = DEFAULT_KAPPA;
    localStorage.setItem('cal_kappa', DEFAULT_KAPPA);
}

let KAPPA = savedKappaStorage;
let I_0 = parseNumInput(localStorage.getItem('cal_i0'), DEFAULT_I0);
// De correctie mag alleen aan als κ en I₀ ook met gecorrigeerde periodes zijn bepaald.
// Een kalibratie van vóór v6.7 blijft daardoor dezelfde SW geven tot er opnieuw gekalibreerd is.
let calAmpCorrected = localStorage.getItem('cal_amp_corrected') === '1';

function markCalibrationAmpCorrected() {
    calAmpCorrected = true;
    localStorage.setItem('cal_amp_corrected', '1');
}

// Opgeslagen instellingen Staaf 1 (standaard: 159g, 500mm, 267.5mm offset)
let savedRod1Mass = parseNumInput(localStorage.getItem('cal_rod1_mass'), 159.0);
let savedRod1LengthMm = parseNumInput(localStorage.getItem('cal_rod1_length_mm'), 500.0);
let savedRod1OffsetMm = parseNumInput(localStorage.getItem('cal_rod1_offset_mm'), 267.5);

// Opgeslagen instellingen Staaf 2 (standaard: 448.7g, 500mm, 267.5mm offset)
let savedRod2Mass = parseNumInput(localStorage.getItem('cal_rod2_mass'), 448.7);
let savedRod2LengthMm = parseNumInput(localStorage.getItem('cal_rod2_length_mm'), 500.0);
let savedRod2OffsetMm = parseNumInput(localStorage.getItem('cal_rod2_offset_mm'), 267.5);

// Kalibratie meetreeksen (T1 voor Staaf 1, T2 voor Staaf 2)
let calReadingsT1 = [];
let calReadingsT2 = [];
let tempT1 = null;
let tempT2 = null;

// --- Talen & Vertalingen ---
let currentLang = localStorage.getItem('app_lang') || 'nl';

const translations = {
    nl: {
        headerUnit: "SW: 10cm Std | TW: Torsie",
        modeSW: "1. Swingweight (SW)",
        modeTW: "2. Twistweight (TW)",
        swTitle: "Swingweight",
        twTitle: "Twistweight",
        mass: "Massa (g)",
        balance: "Balans (cm)",
        badgeSW: "SWINGWEIGHT METING",
        badgeTW: "TWISTWEIGHT (TORSION)",
        btnStartMeasure: "Start Meting",
        saveNew: "Nieuw Racket Opslaan...",
        saveDb: "Opslaan in DB",
        historyTitleSW: "SWINGWEIGHT MEETREEKS",
        historyTitleTW: "TWISTWEIGHT MEETREEKS",
        count: "Aantal",
        mean: "Gemiddelde",
        diff: "Verschil",
        dbTitle: "RACKET DATABASE",
        exportCsv: "Exporteer CSV",
        importCsv: "Importeer CSV",
        dbSub: "OPGESLAGEN RACKETS",
        dbEmptyOption: "-- Kies een racket uit Database --",
        aiTitle: "HAPPYRACKET AI",
        aiSelect: "Selecteer Racket & Doelen",
        targetMass: "Doel Gram",
        targetBal: "Doel Balans (cm)",
        targetSW: "Doel SW",
        targetTW: "Doel TW",
        aiBtn: "Start Tuning Analyse",
        aiPlaceholder: "Typ je vraag (bijv. verander de snaar naar...)",
        aiInstruction: "Je bent de professionele AI Tuning Assistent van 'HappyRacket'. Spreek en antwoord ALTIJD in vloeiend Nederlands en gebruik de term 'HappyRacket' af en toe subtiel. Spreek de klant enthousiast en direct aan.",
        calTitle: "MACHINE KALIBRATIE",
        calStep1: "STAAF 1 (ALUMINIUM STAAF)",
        calStep2: "STAAF 2 (TWEEDE / RVS STAAF)",
        rodLengthLabel: "Lengte (mm)",
        holderLabel: "Rackethouder",
        holderV4: "Huidige houder (as op 90,5 mm)",
        holderV5: "Nieuwe houder (as op 100,0 mm)",
        holderV6: "Klemhouder v6 (as op 100,0 mm)",
        holderChanged: "Houder gewijzigd. Kalibreer beide staven opnieuw voordat je gaat meten.",
        ampCorrOn: "uitslagcorrectie aan",
        ampCorrOff: "uitslagcorrectie uit (kalibreer opnieuw)",
        rodOffsetLabel: "Offset (mm)",
        rodInfo: "2-Staven Kalibratie (berekent κ én I₀):",
        rodMass: "<strong>Massa (g):</strong> Exacte gewicht van de betreffende staaf op een weegschaal.",
        rodLength: "<strong>Lengte (mm):</strong> Totale lengte van de staaf (bijv. 500 mm).",
        rodOffset: "<strong>Offset d (mm):</strong> Afstand van het midden van de staaf tot de rotatie-as. In het staafgat, dat 17.5 mm vóór de as begint, is dit: <code>(Lengte / 2) + 17.5 mm</code>. Bij klemhouder v6: <code>(Lengte / 2) - 40 mm</code>.",
        calT1Label: "Gemeten Periode Staaf 1 (T₁)",
        calT1Btn: "Meet Staaf 1 (via Telefoon)",
        calT2Label: "Gemeten Periode Staaf 2 (T₂)",
        calT2Btn: "Meet Staaf 2 (via Telefoon)",
        calResults: "KALIBRATIE RESULTATEN",
        calSave: "Kalibratie Opslaan",
        settingsTitle: "INSTELLINGEN",
        langLabel: "Taal / Language",
        apiKeyLabel: "Gemini API Sleutel",
        saveKeyBtn: "Opslaan",
        modalStrungVsUnstrung: "Bespannen vs Onbespannen",
        modalStrung: "Gemeten: Bespannen",
        modalUnstrung: "Gemeten: Onbespannen",
        modalConvInfo: "Berekent exact de invloed van het gekozen fysieke snaarprofiel op gewicht en swingweight.",
        modalStringChoice: "Snaarkeuze & Spanning",
        modalStringInfo: "Vul hier het merk, type en de spankracht in (bijv. RPM Blast 1.25 op 24kg).",
        modalStringName: "Merk & Type Snaar",
        modalStringNamePlaceholder: "Bijv. Babolat Synthetic Gut 1.30",
        modalProfileMain: "Profiel (Lengte/Main)",
        modalProfileCross: "Profiel (Breedte/Cross)",
        modalSaveString: "Alle Wijzigingen Opslaan",
        modalReload: "Herlaad in Meting",
        modalOpenAI: "Open in AI Coach",
        tapStart: "Leg telefoon in houder en tik op Start.",
        recording: "Slingeringen meten...",
        stopping: "Klaar! Reset over",
        manualInputBtn: "Handmatige Invoer",
        alertNoData: "Voer eerst minimaal 1 meting uit.",
        alertSaved: "Succesvol opgeslagen!",
        confirmDel: "Weet je zeker dat je dit racket wilt verwijderen? Deze actie kan niet ongedaan worden gemaakt.",
        confirmNew: "Weet je zeker dat je een nieuwe meetreeks wilt starten? Huidige metingen gaan verloren.",
        strungEst: "Geschat onbespannen",
        unstrungEst: "Geschat bespannen",
        manualPrompt: "Handmatige tijdinvoer voor",
        manualPromptDesc: "Voer gemeten slingertijd T in seconden in",
        aiGreeting: "Hallo! Welkom bij de HappyRacket Tuning Assistent. Selecteer hierboven een racket, of vraag me direct om advies over loodverdeling, snaren of balansaanpassingen!",
        confirmOverrideMeasurements: "WAARSCHUWING:\nJe past het gemiddelde handmatig aan. Hierdoor worden je eerdere losse metingen voor dit racket definitief overschreven.\n\nWeet je het zeker?",
        editMeasurementsBtn: "Losse Metingen Bewerken",
        editMeasurementsTitle: "Losse Metingen Bewerken",
        swMeasurementsTitle: "Swingweight Metingen",
        twMeasurementsTitle: "Twistweight Metingen",
        saveMeasurementsBtn: "Metingen Opslaan & Herberekenen",
        prepText: "Houd op spanning & laat los! Start in",
        errQuiet: "Geen beweging gedetecteerd (machine stond stil)."
    },
    en: {
        headerUnit: "SW: 10cm Std | TW: Torsion",
        modeSW: "1. Swingweight (SW)",
        modeTW: "2. Twistweight (TW)",
        swTitle: "Swingweight",
        twTitle: "Twistweight",
        mass: "Mass (g)",
        balance: "Balance (cm)",
        badgeSW: "SWINGWEIGHT MEASUREMENT",
        badgeTW: "TWISTWEIGHT (TORSION)",
        btnStartMeasure: "Start Measurement",
        saveNew: "Save New Racket...",
        saveDb: "Save to DB",
        historyTitleSW: "SWINGWEIGHT HISTORY",
        historyTitleTW: "TWISTWEIGHT HISTORY",
        count: "Count",
        mean: "Average",
        diff: "Difference",
        dbTitle: "RACKET DATABASE",
        exportCsv: "Export CSV",
        importCsv: "Import CSV",
        dbSub: "SAVED RACKETS",
        dbEmptyOption: "-- Select a racket from Database --",
        aiTitle: "HAPPYRACKET AI",
        aiSelect: "Select Racket & Targets",
        targetMass: "Target Grams",
        targetBal: "Target Balance (cm)",
        targetSW: "Target SW",
        targetTW: "Target TW",
        aiBtn: "Start Tuning Analysis",
        aiPlaceholder: "Type your question (e.g., change string to...)",
        aiInstruction: "You are the professional AI Tuning Assistant for 'HappyRacket'. ALWAYS speak and answer in fluent English. Use English tennis terminology. Address the customer directly and enthusiastically.",
        calTitle: "MACHINE CALIBRATION",
        calStep1: "ROD 1 (ALUMINUM ROD)",
        calStep2: "ROD 2 (SECOND / STEEL ROD)",
        rodLengthLabel: "Length (mm)",
        holderLabel: "Racket holder",
        holderV4: "Current holder (axis at 90.5 mm)",
        holderV5: "New holder (axis at 100.0 mm)",
        holderV6: "Clamp holder v6 (axis at 100.0 mm)",
        holderChanged: "Holder changed. Recalibrate both rods before measuring.",
        ampCorrOn: "amplitude correction on",
        ampCorrOff: "amplitude correction off (recalibrate)",
        rodOffsetLabel: "Offset (mm)",
        rodInfo: "2-Rod Calibration (calculates κ and I₀):",
        rodMass: "<strong>Mass (g):</strong> Exact weight of the rod on a scale.",
        rodLength: "<strong>Length (mm):</strong> Total length of the rod (e.g., 500 mm).",
        rodOffset: "<strong>Offset d (mm):</strong> Distance from rod center to pivot axis. In the rod hole, which starts 17.5 mm in front of the axis: <code>(Length / 2) + 17.5 mm</code>. With clamp holder v6: <code>(Length / 2) - 40 mm</code>.",
        calT1Label: "Measured Period Rod 1 (T₁)",
        calT1Btn: "Measure Rod 1 (with Phone)",
        calT2Label: "Measured Period Rod 2 (T₂)",
        calT2Btn: "Measure Rod 2 (with Phone)",
        calResults: "CALIBRATION RESULTS",
        calSave: "Save Calibration",
        settingsTitle: "SETTINGS",
        langLabel: "Taal / Language",
        apiKeyLabel: "Gemini API Key",
        saveKeyBtn: "Save",
        modalStrungVsUnstrung: "Strung vs Unstrung",
        modalStrung: "Measured: Strung",
        modalUnstrung: "Measured: Unstrung",
        modalConvInfo: "Calculates the exact influence of the chosen physical string profile on weight and swingweight.",
        modalStringChoice: "String Choice & Tension",
        modalStringInfo: "Enter the brand, type, and tension here (e.g., RPM Blast 1.25 at 24kg).",
        modalStringName: "String Brand & Type",
        modalStringNamePlaceholder: "E.g. Babolat Synthetic Gut 1.30",
        modalProfileMain: "Profile (Mains)",
        modalProfileCross: "Profile (Crosses)",
        modalSaveString: "Save All Changes",
        modalReload: "Reload in Measurement",
        modalOpenAI: "Open in AI Coach",
        tapStart: "Place phone in cradle and tap Start.",
        recording: "Recording oscillations...",
        stopping: "Done! Reset in",
        manualInputBtn: "Manual Input",
        alertNoData: "Please perform at least 1 measurement first.",
        alertSaved: "Successfully saved!",
        confirmDel: "Are you sure you want to delete this racket? This action cannot be undone.",
        confirmNew: "Are you sure you want to start a new measurement series? Current unsaved measurements will be lost.",
        strungEst: "Estimated unstrung",
        unstrungEst: "Estimated strung",
        manualPrompt: "Manual time input for",
        manualPromptDesc: "Enter measured swing time T in seconds",
        aiGreeting: "Hello! Welcome to the HappyRacket Tuning Assistant. Select a racket above or ask me directly for advice on lead placement, strings, or balance adjustments!",
        confirmOverrideMeasurements: "WARNING:\nYou are changing the average manually. This will permanently overwrite your previous individual measurements for this racket.\n\nAre you sure?",
        editMeasurementsBtn: "Edit Individual Measurements",
        editMeasurementsTitle: "Edit Individual Measurements",
        swMeasurementsTitle: "Swingweight Measurements",
        twMeasurementsTitle: "Twistweight Measurements",
        saveMeasurementsBtn: "Save Measurements & Recalculate",
        prepText: "Hold deflected & release! Starts in",
        errQuiet: "No motion detected (cradle was still)."
    },
    de: {
        headerUnit: "SW: 10cm Std | TW: Torsion",
        modeSW: "1. Schwunggewicht (SW)",
        modeTW: "2. Twistweight (TW)",
        swTitle: "Schwunggewicht",
        twTitle: "Twistweight",
        mass: "Masse (g)",
        balance: "Balance (cm)",
        badgeSW: "SCHWUNGGEWICHT MESSUNG",
        badgeTW: "TWISTWEIGHT (TORSION)",
        btnStartMeasure: "Messung Starten",
        saveNew: "Neuen Schläger speichern...",
        saveDb: "In DB speichern",
        historyTitleSW: "SCHWUNGGEWICHT VERLAUF",
        historyTitleTW: "TWISTWEIGHT VERLAUF",
        count: "Anzahl",
        mean: "Durchschnitt",
        diff: "Differenz",
        dbTitle: "SCHLÄGER DATENBANK",
        exportCsv: "CSV Exportieren",
        importCsv: "CSV Importieren",
        dbSub: "GESPEICHERTE SCHLÄGER",
        dbEmptyOption: "-- Wähle einen Schläger aus Datenbank --",
        aiTitle: "HAPPYRACKET KI",
        aiSelect: "Schläger & Ziele auswählen",
        targetMass: "Ziel Gramm",
        targetBal: "Ziel Balance (cm)",
        targetSW: "Ziel SW",
        targetTW: "Ziel TW",
        aiBtn: "Tuning-Analyse starten",
        aiPlaceholder: "Stell deine Frage (z.B. Saite ändern in...)",
        aiInstruction: "Du bist der professionelle KI-Tuning-Assistent von 'HappyRacket'. Sprich und antworte IMMER auf fließendem Deutsch. Verwende deutsche Tennis-Fachbegriffe. Sprich den Kunden begeistert und direkt an.",
        calTitle: "MASCHINENKALIBRIERUNG",
        calStep1: "STAB 1 (ALUMINIUMSTAB)",
        calStep2: "STAB 2 (ZWEITER / EDELSTAHLSTAB)",
        rodLengthLabel: "Länge (mm)",
        holderLabel: "Schlägerhalter",
        holderV4: "Aktueller Halter (Achse bei 90,5 mm)",
        holderV5: "Neuer Halter (Achse bei 100,0 mm)",
        holderV6: "Klemmhalter v6 (Achse bei 100,0 mm)",
        holderChanged: "Halter geändert. Beide Stäbe vor dem Messen neu kalibrieren.",
        ampCorrOn: "Amplitudenkorrektur an",
        ampCorrOff: "Amplitudenkorrektur aus (neu kalibrieren)",
        rodOffsetLabel: "Offset (mm)",
        rodInfo: "2-Stab-Kalibrierung (berechnet κ und I₀):",
        rodMass: "<strong>Masse (g):</strong> Exaktes Gewicht des Stabs auf der Waage.",
        rodLength: "<strong>Länge (mm):</strong> Gesamtlänge des Stabs (z.B. 500 mm).",
        rodOffset: "<strong>Offset d (mm):</strong> Abstand von Stabmitte zur Rotationsachse. Im Stabloch, das 17.5 mm vor der Achse beginnt: <code>(Länge / 2) + 17.5 mm</code>. Mit Klemmhalter v6: <code>(Länge / 2) - 40 mm</code>.",
        calT1Label: "Gemessene Periode Stab 1 (T₁)",
        calT1Btn: "Messe Stab 1 (mit Handy)",
        calT2Label: "Gemessene Periode Stab 2 (T₂)",
        calT2Btn: "Messe Stab 2 (mit Handy)",
        calResults: "KALIBRIERUNGSERGEBNISSE",
        calSave: "Kalibrierung Speichern",
        settingsTitle: "EINSTELLUNGEN",
        langLabel: "Taal / Language",
        apiKeyLabel: "Gemini API Schlüssel",
        saveKeyBtn: "Speichern",
        modalStrungVsUnstrung: "Besaitet vs Unbesaitet",
        modalStrung: "Gemessen: Besaitet",
        modalUnstrung: "Gemessen: Unbesaitet",
        modalConvInfo: "Berechnet den genauen Einfluss des gewählten Saitenprofils auf Gewicht und Schwunggewicht.",
        modalStringChoice: "Saitenwahl & Spannung",
        modalStringInfo: "Geben Sie hier Marke, Typ und Spannung ein (z. B. RPM Blast 1.25 mit 24 kg).",
        modalStringName: "Saitenmarke & Typ",
        modalStringNamePlaceholder: "Z.B. Babolat Synthetic Gut 1.30",
        modalProfileMain: "Profil (Längs/Main)",
        modalProfileCross: "Profil (Quer/Cross)",
        modalSaveString: "Alle Änderungen Speichern",
        modalReload: "In Messung neu laden",
        modalOpenAI: "In KI Coach öffnen",
        tapStart: "Handy einlegen und Start tippen.",
        recording: "Schwingungen messen...",
        stopping: "Fertig! Reset in",
        manualInputBtn: "Manuelle Eingabe",
        alertNoData: "Bitte führen Sie zuerst mindestens 1 Messung durch.",
        alertSaved: "Erfolgreich gespeichert!",
        confirmDel: "Möchten Sie diesen Schläger wirklich löschen? Dies kann nicht rückgängig gemacht werden.",
        confirmNew: "Sind Sie sicher, dass Sie eine neue Messreihe starten möchten? Nicht gespeicherte Messungen gehen verloren.",
        strungEst: "Geschätzt unbesaitet",
        unstrungEst: "Geschätzt besaitet",
        manualPrompt: "Manuelle Zeiteingabe für",
        manualPromptDesc: "Gemessene Schwungzeit T in Sekunden eingeben",
        aiGreeting: "Hallo! Willkommen beim HappyRacket Tuning Assistent. Wähle oben einen Schläger aus oder frage mich direkt nach Ratschlägen zu Bleigewichten, Saiten oder Balanceanpassungen!",
        confirmOverrideMeasurements: "WARNUNG:\nSie ändern den Durchschnitt manuell. Dadurch werden Ihre vorherigen Einzelmessungen für diesen Schläger überschrieben.\n\nSind Sie sicher?",
        editMeasurementsBtn: "Einzelmessungen bearbeiten",
        editMeasurementsTitle: "Einzelmessungen bearbeiten",
        swMeasurementsTitle: "Schwunggewicht Messungen",
        twMeasurementsTitle: "Twistweight Messungen",
        saveMeasurementsBtn: "Messungen Speichern & Berechnen",
        prepText: "Auslenken & loslassen! Start in",
        errQuiet: "Keine Bewegung erkannt (Maschine stand still)."
    }
};

const t = (key) => translations[currentLang][key] || key;

// --- Vaste Snaarprofielen Database ---
const STRING_PROFILES = [
    { id: 'poly_std', label: 'Polyester Standard (1.25mm / 17)', mass: 16.0, balShift: 1.1, swAdd: 30 },
    { id: 'poly_thick', label: 'Polyester Thick (1.30mm / 16)', mass: 18.0, balShift: 1.2, swAdd: 34 },
    { id: 'poly_thin', label: 'Polyester Thin (1.20mm / 18)', mass: 14.5, balShift: 1.0, swAdd: 27 },
    { id: 'multi', label: 'Multifilament / Syn Gut (1.30mm)', mass: 15.0, balShift: 1.0, swAdd: 28 },
    { id: 'gut', label: 'Natural Gut (1.30mm)', mass: 16.5, balShift: 1.15, swAdd: 31 }
];

// --- Gescheiden Meetdata (SW vs TW) ---
let currentMode = 'sw'; 
let swMeasurements = [];
let twistMeasurements = [];
let lastMeasuredPeriodSec = null;

// Gyroscoop Signaalverwerking State (Hoog-precisie modus)
let risingCrossTimes = [];  
let fallingCrossTimes = []; 
let halfPeriodReadings = []; 
let armedDirection = 0;
let prevOmega = null;
let prevSampleTime = null;
let lastZeroCrossTime = null;
let lastCrossDirection = 0;
let lockedAxis = null; 

let measurementTimeoutId;
let countdownIntervalId;
let isMeasuring = false;
let currentCountdown = 0;

let currentCalculatedSW = 0;
let currentCalculatedTwist = 0;
let currentCalculatedIcm = 0;
let currentCalculatedRecoil = 0;

// Database & State
let racketDatabase = JSON.parse(localStorage.getItem('racket_db')) || [];
let activeModalRacketId = null;
let isStrungMeasured = true;

// Edit Measurements State
let tempEditSW = [];
let tempEditTW = [];

// --- Gemini AI API Key & Setup ---
let geminiApiKey = localStorage.getItem('gemini_user_api_key') || '';
let aiChatHistory = [];

// --- DOM Elements ---
const pages = document.querySelectorAll('.page');
const navButtons = document.querySelectorAll('.nav-button');
const mainActionBtn = document.getElementById('mainActionBtn');
const statusMessage = document.getElementById('statusMessage');
const currentDisplayValue = document.getElementById('currentDisplayValue');
const activeModeBadge = document.getElementById('activeModeBadge');
const historySectionTitle = document.getElementById('historySectionTitle');

const cardSW = document.getElementById('cardSW');
const cardTW = document.getElementById('cardTW');
const valOverviewSW = document.getElementById('valOverviewSW');
const valOverviewTW = document.getElementById('valOverviewTW');

const groupCount = document.getElementById('groupCount');
const groupMean = document.getElementById('groupMean');
const groupDifference = document.getElementById('groupDifference');
const measurementList = document.getElementById('measurementList');
const addMeasurementBtn = document.getElementById('addMeasurementBtn');

const modeSWBtn = document.getElementById('modeSWBtn');
const modeTwistBtn = document.getElementById('modeTwistBtn');

const racketMassInput = document.getElementById('racketMass');
const racketBalanceInput = document.getElementById('racketBalance');

const valIcm = document.getElementById('valIcm');
const valRecoil = document.getElementById('valRecoil');
const valPeriod = document.getElementById('valPeriod');
const racketNameInput = document.getElementById('racketNameInput');
const btnSaveRacket = document.getElementById('btnSaveRacket');

const databaseList = document.getElementById('databaseList');
const btnExportCSV = document.getElementById('btnExportCSV');
const btnImportCSV = document.getElementById('btnImportCSV');
const csvFileInput = document.getElementById('csvFileInput');

// AI Elements
const aiSelectRacket = document.getElementById('aiSelectRacket');
const aiTargetMass = document.getElementById('aiTargetMass');
const aiTargetBal = document.getElementById('aiTargetBal');
const aiTargetSW = document.getElementById('aiTargetSW');
const aiTargetTW = document.getElementById('aiTargetTW'); 
const btnStartAICoach = document.getElementById('btnStartAICoach');
const aiChatContainer = document.getElementById('aiChatContainer');
const aiChatInput = document.getElementById('aiChatInput');
const btnSendChat = document.getElementById('btnSendChat');

// Settings Elements
const apiKeyInput = document.getElementById('apiKeyInput');
const btnSaveApiKey = document.getElementById('btnSaveApiKey');
const settingsActiveCal = document.getElementById('settingsActiveCal');

// Modal Elements
const racketDetailModal = document.getElementById('racketDetailModal');
const modalCloseBtn = document.getElementById('modalCloseBtn');
const modalRacketNameInput = document.getElementById('modalRacketNameInput'); 
const modalMassInput = document.getElementById('modalMassInput');
const modalBalanceInput = document.getElementById('modalBalanceInput');
const modalSWInput = document.getElementById('modalSWInput');
const modalTwistInput = document.getElementById('modalTwistInput');

const btnToggleStrungState = document.getElementById('btnToggleStrungState');
const strungConversionDisplay = document.getElementById('strungConversionDisplay');
const modalStringNameInput = document.getElementById('modalStringNameInput'); 
const modalSelectMain = document.getElementById('modalSelectMain');
const modalTensionMain = document.getElementById('modalTensionMain');
const modalSelectCross = document.getElementById('modalSelectCross');
const modalTensionCross = document.getElementById('modalTensionCross');
const btnSaveModalString = document.getElementById('btnSaveModalString');
const btnModalLoadToMeasure = document.getElementById('btnModalLoadToMeasure');
const btnModalOpenInAI = document.getElementById('btnModalOpenInAI');

const infoConversionBtn = document.getElementById('infoConversionBtn');
const infoConversionBox = document.getElementById('infoConversionBox');
const infoStringBtn = document.getElementById('infoStringBtn');
const infoStringBox = document.getElementById('infoStringBox');

// Edit Measurements Elements
const editMeasurementsModal = document.getElementById('editMeasurementsModal');
const closeEditMeasurementsBtn = document.getElementById('closeEditMeasurementsBtn');
const btnOpenEditMeasurements = document.getElementById('btnOpenEditMeasurements');
const swMeasurementsEditList = document.getElementById('swMeasurementsEditList');
const twMeasurementsEditList = document.getElementById('twMeasurementsEditList');
const btnAddTempSW = document.getElementById('btnAddTempSW');
const btnAddTempTW = document.getElementById('btnAddTempTW');
const btnSaveEditedMeasurements = document.getElementById('btnSaveEditedMeasurements');

// Calibration DOM (Staaf 1 & Staaf 2)
const calRod1Mass = document.getElementById('calRod1Mass');
const calRod1Length = document.getElementById('calRod1Length');
const calRod1Offset = document.getElementById('calRod1Offset');
const btnAutoOffset1 = document.getElementById('btnAutoOffset1');
const calT1Display = document.getElementById('calT1Display');
const calCount1Badge = document.getElementById('calCount1Badge');
const calRod1InertiaInfo = document.getElementById('calRod1InertiaInfo');
const btnCalibrateT1 = document.getElementById('btnCalibrateT1');

const calRod2Mass = document.getElementById('calRod2Mass');
const calRod2Length = document.getElementById('calRod2Length');
const calRod2Offset = document.getElementById('calRod2Offset');
const btnAutoOffset2 = document.getElementById('btnAutoOffset2');
const calT2Display = document.getElementById('calT2Display');
const calCount2Badge = document.getElementById('calCount2Badge');
const calRod2InertiaInfo = document.getElementById('calRod2InertiaInfo');
const btnCalibrateT2 = document.getElementById('btnCalibrateT2');

const btnResetCalMeasurements = document.getElementById('btnResetCalMeasurements');
const btnSaveCalibration = document.getElementById('btnSaveCalibration');
const calInputKappa = document.getElementById('calInputKappa');
const calInputI0 = document.getElementById('calInputI0');
const calStatusHint = document.getElementById('calStatusHint');
const infoToggleBtn = document.getElementById('infoToggleBtn');
const rodInfoBox = document.getElementById('rodInfoBox');

function updateSettingsCalDisplay() {
    if (settingsActiveCal) {
        settingsActiveCal.innerText = `κ = ${KAPPA.toFixed(4)} | I₀ = ${I_0.toFixed(5)} | ${t(calAmpCorrected ? 'ampCorrOn' : 'ampCorrOff')}`;
    }
}

function applyLanguage(lang) {
    currentLang = lang;
    localStorage.setItem('app_lang', lang);
    
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (translations[lang][key]) {
            el.innerHTML = translations[lang][key]; 
        }
    });
    
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        const key = el.getAttribute('data-i18n-placeholder');
        if (translations[lang][key]) {
            el.placeholder = translations[lang][key];
        }
    });

    if (activeModeBadge) activeModeBadge.innerText = currentMode === 'sw' ? t('badgeSW') : t('badgeTW');
    if (historySectionTitle) historySectionTitle.innerText = currentMode === 'sw' ? t('historyTitleSW') : t('historyTitleTW');
    
    if (aiSelectRacket && aiSelectRacket.options.length > 0) {
        aiSelectRacket.options[0].text = t('dbEmptyOption');
    }
    
    if (btnToggleStrungState) {
        btnToggleStrungState.innerText = isStrungMeasured ? t('modalStrung') : t('modalUnstrung');
    }

    if (mainActionBtn && mainActionBtn.dataset.state === 'ready_to_measure') {
        const modeLabel = currentMode === 'sw' ? 'SW' : 'TWIST';
        mainActionBtn.textContent = `Start ${modeLabel}`;
        if (statusMessage) statusMessage.innerText = t('tapStart');
    }
}

// --- Gyroscoop & Bewegingssensoren (v6.5 Damped Sine & Monitor Engine) ---
let gyroscope = null;
let sensorAvailable = false;

// v6.5 Buffers, Monitoring & Fit-geschiedenis
let rawGyroSamples = [];          // [{ tRaw, tPerf, x, y, z }, ...]
let liveCompleteTimeMs = null;    // performance.now() moment waarop 10 schone cycli binnen zijn
let activeFinishCallback = null;
let lastFitDiagnostics = null;    // { fitResidual, sampleRateHz, cyclesUsed, method }
let isMonitoringRelease = false;  // Wacht na het aftellen op daadwerkelijke loslaatbeweging
let onReleaseDetectedCallback = null;
let swFitHistory = [];            // Fit-waarden per losse SW-meting voor buitenbeentje-markering
let twistFitHistory = [];         // Fit-waarden per losse TW-meting voor buitenbeentje-markering

function resetGyroTracking() {
    risingCrossTimes = [];
    fallingCrossTimes = [];
    halfPeriodReadings = [];
    rawGyroSamples = [];
    armedDirection = 0;
    prevOmega = null;
    prevSampleTime = null;
    lastZeroCrossTime = null;
    lastCrossDirection = 0;
    lockedAxis = null;
    liveCompleteTimeMs = null;
    lastFitDiagnostics = null;
    isMonitoringRelease = false;
    onReleaseDetectedCallback = null;
}

function handleRawGyroAxes(x, y, z, rawHwTime) {
    if (!isMeasuring && !isMonitoringRelease) return;

    // Monitor-fase na het aftellen: wacht tot het racket/staaf echt losgelaten wordt
    if (isMonitoringRelease) {
        const mag = Math.hypot(x, y, z);
        if (mag < RELEASE_MOTION_THRESHOLD) return;

        isMonitoringRelease = false;
        isMeasuring = true;
        if (typeof onReleaseDetectedCallback === 'function') {
            const cb = onReleaseDetectedCallback;
            onReleaseDetectedCallback = null;
            cb();
        }
    }

    const perfNow = performance.now();
    rawGyroSamples.push({
        tRaw: rawHwTime,
        tPerf: perfNow,
        x: x,
        y: y,
        z: z
    });

    // Live voortgangs- en cyclusbewaking (alleen voor UI en automatisch stoppen)
    if (!lockedAxis) {
        const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
        if (Math.max(ax, ay, az) > PEAK_THRESHOLD) {
            if (ay >= ax && ay >= az) lockedAxis = 'y';
            else if (az >= ax && az >= ay) lockedAxis = 'z';
            else lockedAxis = 'x';
        } else {
            return;
        }
    }

    const liveOmega = lockedAxis === 'y' ? y : (lockedAxis === 'z' ? z : x);
    processLiveGyroProgress(liveOmega, perfNow);
}

async function startSensors() {
    if ('Gyroscope' in window) {
        try {
            gyroscope = new Gyroscope({ frequency: 100 });
            gyroscope.addEventListener('reading', () => {
                if (!isMeasuring && !isMonitoringRelease) return;
                handleRawGyroAxes(
                    gyroscope.x || 0,
                    gyroscope.y || 0,
                    gyroscope.z || 0,
                    gyroscope.timestamp
                );
            });
            await gyroscope.start();
            sensorAvailable = true;
            updateUIState('ready_to_measure');
            return;
        } catch (error) {
            console.warn("Gyroscope API viel terug op DeviceMotion:", error);
        }
    }

    if ('DeviceMotionEvent' in window) {
        window.addEventListener('devicemotion', (event) => {
            if ((!isMeasuring && !isMonitoringRelease) || !event.rotationRate) return;
            const degToRad = Math.PI / 180;
            // DeviceMotion mapping: beta = X, gamma = Y, alpha = Z
            const x = (event.rotationRate.beta || 0) * degToRad;
            const y = (event.rotationRate.gamma || 0) * degToRad;
            const z = (event.rotationRate.alpha || 0) * degToRad;
            handleRawGyroAxes(x, y, z, event.timeStamp);
        });
        sensorAvailable = true;
        updateUIState('ready_to_measure');
        return;
    }

    sensorAvailable = false;
    if (statusMessage) statusMessage.innerText = "Sensor offline. " + t('manualInputBtn');
    updateUIState('error');
}

function processLiveGyroProgress(omega, perfNowMs) {
    // Fix v6.4: Controleer EERST de nuldoorgang met de vorige armedDirection, update pas DAARNA
    if (prevOmega !== null && prevSampleTime !== null && perfNowMs > prevSampleTime) {
        if (armedDirection === 1 && prevOmega > 0 && omega <= 0) {
            const fraction = prevOmega / (prevOmega - omega);
            const exactCrossTime = prevSampleTime + fraction * (perfNowMs - prevSampleTime);
            recordZeroCrossing(exactCrossTime, -1);
            armedDirection = 0;
        } else if (armedDirection === -1 && prevOmega < 0 && omega >= 0) {
            const fraction = Math.abs(prevOmega) / (Math.abs(prevOmega) + omega);
            const exactCrossTime = prevSampleTime + fraction * (perfNowMs - prevSampleTime);
            recordZeroCrossing(exactCrossTime, 1);
            armedDirection = 0;
        }
    }

    if (omega > PEAK_THRESHOLD) {
        armedDirection = 1;
    } else if (omega < -PEAK_THRESHOLD) {
        armedDirection = -1;
    }

    prevOmega = omega;
    prevSampleTime = perfNowMs;

    if (liveCompleteTimeMs !== null && (perfNowMs - liveCompleteTimeMs) >= POST_CROSSING_BUFFER_MS) {
        if (typeof activeFinishCallback === 'function') {
            const cb = activeFinishCallback;
            activeFinishCallback = null;
            cb();
        }
    }
}

function recordZeroCrossing(crossTime, direction) {
    if (direction === 1) {
        risingCrossTimes.push(crossTime);
    } else {
        fallingCrossTimes.push(crossTime);
    }

    if (lastZeroCrossTime !== null && lastCrossDirection !== direction) {
        const halfPeriodSec = (crossTime - lastZeroCrossTime) / 1000.0;
        const fullPeriodSec = halfPeriodSec * 2.0;

        if (fullPeriodSec >= MIN_PERIOD_SEC && fullPeriodSec <= MAX_PERIOD_SEC) {
            halfPeriodReadings.push(fullPeriodSec);
        }
    }
    lastZeroCrossTime = crossTime;
    lastCrossDirection = direction;

    const totalCrossings = risingCrossTimes.length + fallingCrossTimes.length;
    const neededCrossings = SETTLING_CROSSINGS_TO_SKIP + TARGET_CLEAN_CROSSINGS; // 2 + 11 = 13

    if (totalCrossings > SETTLING_CROSSINGS_TO_SKIP && statusMessage && mainActionBtn && mainActionBtn.dataset.state === 'recording') {
        const cleanDone = Math.min(
            TARGET_CLEAN_CYCLES,
            Math.floor((totalCrossings - SETTLING_CROSSINGS_TO_SKIP) / 2)
        );
        statusMessage.innerText = `${t('recording')} (${cleanDone}/${TARGET_CLEAN_CYCLES})`;
    }

    if (totalCrossings >= neededCrossings && liveCompleteTimeMs === null) {
        liveCompleteTimeMs = crossTime;
    }
}

// Fix 1: Driftvrije tijdlijn (verankerd op t0, automatische eenheidscheck, filtert dubbele timestamps)
function buildCleanTimeline(rawBuf) {
    if (!rawBuf || rawBuf.length < 15) return [];

    const totalPerfMs = rawBuf[rawBuf.length - 1].tPerf - rawBuf[0].tPerf;
    if (totalPerfMs <= 150) return [];

    let hasValidHw = true;
    let hwIncreasingCount = 0;
    for (let i = 0; i < rawBuf.length; i++) {
        const tr = rawBuf[i].tRaw;
        if (typeof tr !== 'number' || isNaN(tr) || tr <= 0) {
            hasValidHw = false;
            break;
        }
        if (i > 0 && tr > rawBuf[i - 1].tRaw) hwIncreasingCount++;
    }

    let useHw = false;
    let hwScale = 1.0;

    if (hasValidHw && hwIncreasingCount >= rawBuf.length * 0.7) {
        const totalHw = rawBuf[rawBuf.length - 1].tRaw - rawBuf[0].tRaw;
        if (totalHw > 0) {
            const ratio = totalHw / totalPerfMs;
            if (ratio > 0.85 && ratio < 1.15) {
                hwScale = 1.0;
                useHw = true;
            } else if (ratio > 850 && ratio < 1150) {
                hwScale = 0.001; // microseconden -> ms
                useHw = true;
            } else if (ratio > 0.00085 && ratio < 0.00115) {
                hwScale = 1000.0; // seconden -> ms
                useHw = true;
            } else if (ratio > 850000 && ratio < 1150000) {
                hwScale = 1e-6; // nanoseconden -> ms
                useHw = true;
            }
        }
    }

    const t0 = useHw ? rawBuf[0].tRaw * hwScale : rawBuf[0].tPerf;
    const timeline = [];
    let lastT = -1;

    for (let i = 0; i < rawBuf.length; i++) {
        const tMs = useHw ? (rawBuf[i].tRaw * hwScale - t0) : (rawBuf[i].tPerf - t0);
        if (tMs > lastT + 0.5) {
            timeline.push({ t: tMs, x: rawBuf[i].x, y: rawBuf[i].y, z: rawBuf[i].z });
            lastT = tMs;
        }
    }
    return timeline;
}

// Fix 2: 3D Principal Component Projection (vindt exacte rotatie-as over gehele meting)
function projectToPrincipalAxis(timeline) {
    const n = timeline.length;
    if (n < 10) return [];

    let mx = 0, my = 0, mz = 0;
    for (let i = 0; i < n; i++) {
        mx += timeline[i].x;
        my += timeline[i].y;
        mz += timeline[i].z;
    }
    mx /= n; my /= n; mz /= n;

    let cxx = 0, cxy = 0, cxz = 0, cyy = 0, cyz = 0, czz = 0;
    for (let i = 0; i < n; i++) {
        const dx = timeline[i].x - mx;
        const dy = timeline[i].y - my;
        const dz = timeline[i].z - mz;
        cxx += dx * dx; cxy += dx * dy; cxz += dx * dz;
        cyy += dy * dy; cyz += dy * dz; czz += dz * dz;
    }

    // Startvector op as met grootste variantie
    let vx = 0, vy = 0, vz = 0;
    if (cxx >= cyy && cxx >= czz) vx = 1;
    else if (cyy >= cxx && cyy >= czz) vy = 1;
    else vz = 1;

    // 15 stappen power iteration voor exacte dominante eigenvector
    for (let iter = 0; iter < 15; iter++) {
        const nx = cxx * vx + cxy * vy + cxz * vz;
        const ny = cxy * vx + cyy * vy + cyz * vz;
        const nz = cxz * vx + cyz * vy + czz * vz;
        const norm = Math.hypot(nx, ny, nz);
        if (norm < 1e-12) break;
        vx = nx / norm;
        vy = ny / norm;
        vz = nz / norm;
    }

    return timeline.map(s => ({
        t: s.t,
        omega: s.x * vx + s.y * vy + s.z * vz
    }));
}

// Hulpfunctie: ruwe nuldoorgangen met hysteresis
function detectRoughCrossings(samples, threshold) {
    const crossings = [];
    let armed = 0;
    let lastCrossTime = null;
    let lastDir = 0;

    for (let i = 0; i < samples.length; i++) {
        const w = samples[i].omega;
        const tNow = samples[i].t;

        // Fix v6.4: Controleer EERST de nuldoorgang vóórdat 'armed' door de nieuwe sample wordt overschreven
        if (i > 0) {
            const wPrev = samples[i - 1].omega;
            const tPrev = samples[i - 1].t;
            if (tNow > tPrev) {
                if (armed === 1 && wPrev > 0 && w <= 0) {
                    const frac = wPrev / (wPrev - w);
                    const tCross = tPrev + frac * (tNow - tPrev);
                    if (lastCrossTime === null || ((tCross - lastCrossTime) >= MIN_PERIOD_SEC * 400.0 && lastDir !== -1)) {
                        crossings.push({ approxTime: tCross, idx: i, direction: -1 });
                        lastCrossTime = tCross;
                        lastDir = -1;
                    }
                    armed = 0;
                } else if (armed === -1 && wPrev < 0 && w >= 0) {
                    const frac = Math.abs(wPrev) / (Math.abs(wPrev) + w);
                    const tCross = tPrev + frac * (tNow - tPrev);
                    if (lastCrossTime === null || ((tCross - lastCrossTime) >= MIN_PERIOD_SEC * 400.0 && lastDir !== 1)) {
                        crossings.push({ approxTime: tCross, idx: i, direction: 1 });
                        lastCrossTime = tCross;
                        lastDir = 1;
                    }
                    armed = 0;
                }
            }
        }

        if (w > threshold) armed = 1;
        else if (w < -threshold) armed = -1;
    }
    return crossings;
}

function refineCrossingTimeOLS(samples, roughCross, windowMs) {
    const tCenter = roughCross.approxTime;
    const localPts = [];

    for (let i = 0; i < samples.length; i++) {
        if (Math.abs(samples[i].t - tCenter) <= windowMs) {
            localPts.push(samples[i]);
        }
    }

    if (localPts.length < 4) {
        const startIdx = Math.max(0, roughCross.idx - 2);
        const endIdx = Math.min(samples.length - 1, roughCross.idx + 1);
        localPts.length = 0;
        for (let i = startIdx; i <= endIdx; i++) localPts.push(samples[i]);
    }

    if (localPts.length < 3) return roughCross.approxTime;

    let sumT = 0, sumW = 0;
    const n = localPts.length;
    for (let i = 0; i < n; i++) {
        sumT += localPts[i].t;
        sumW += localPts[i].omega;
    }
    const meanT = sumT / n;
    const meanW = sumW / n;

    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
        const dt = localPts[i].t - meanT;
        const dw = localPts[i].omega - meanW;
        num += dt * dw;
        den += dt * dt;
    }

    if (den <= 1e-9 || Math.abs(num) <= 1e-9) return roughCross.approxTime;
    const tZero = meanT - (meanW / (num / den));
    if (Math.abs(tZero - tCenter) > windowMs * 1.25) return roughCross.approxTime;
    return tZero;
}

function computeOLSSlopePeriodSec(crossTimesMs) {
    if (!crossTimesMs || crossTimesMs.length < 2) return null;

    const intervals = [];
    for (let i = 1; i < crossTimesMs.length; i++) {
        intervals.push(crossTimesMs[i] - crossTimesMs[i - 1]);
    }
    const sortedInt = [...intervals].sort((a, b) => a - b);
    const medianInt = sortedInt[Math.floor(sortedInt.length / 2)];
    if (medianInt < MIN_PERIOD_SEC * 1000 || medianInt > MAX_PERIOD_SEC * 1000) return null;

    const cleanPts = [{ k: 0, t: crossTimesMs[0] }];
    let currentK = 0;
    for (let i = 1; i < crossTimesMs.length; i++) {
        const dt = crossTimesMs[i] - crossTimesMs[i - 1];
        const stepK = Math.round(dt / medianInt);
        if (stepK >= 1 && stepK <= 2 && Math.abs(dt - stepK * medianInt) / (stepK * medianInt) < 0.08) {
            currentK += stepK;
            cleanPts.push({ k: currentK, t: crossTimesMs[i] });
        } else {
            break;
        }
    }

    const n = cleanPts.length;
    if (n < 2) return null;

    let sumK = 0, sumT = 0;
    for (let i = 0; i < n; i++) {
        sumK += cleanPts[i].k;
        sumT += cleanPts[i].t;
    }
    const meanK = sumK / n;
    const meanT = sumT / n;

    let num = 0, den = 0;
    for (let i = 0; i < n; i++) {
        const dk = cleanPts[i].k - meanK;
        const dt = cleanPts[i].t - meanT;
        num += dk * dt;
        den += dk * dk;
    }

    if (den <= 0) return null;
    return { periodSec: (num / den) / 1000.0, weight: den, count: n };
}

// Lineaire stelsel-oplosser (Gauss-eliminatie met partial pivoting voor 3x3 en 5x5)
function solveLinearSystem(A, b) {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);

    for (let col = 0; col < n; col++) {
        let maxRow = col;
        let maxVal = Math.abs(M[col][col]);
        for (let r = col + 1; r < n; r++) {
            const v = Math.abs(M[r][col]);
            if (v > maxVal) {
                maxVal = v;
                maxRow = r;
            }
        }
        if (maxVal < 1e-12) return null;
        if (maxRow !== col) {
            const tmp = M[col];
            M[col] = M[maxRow];
            M[maxRow] = tmp;
        }

        const pivot = M[col][col];
        for (let r = col + 1; r < n; r++) {
            const factor = M[r][col] / pivot;
            for (let c = col; c <= n; c++) {
                M[r][c] -= factor * M[col][c];
            }
        }
    }

    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
        let sum = M[r][n];
        for (let c = r + 1; c < n; c++) {
            sum -= M[r][c] * x[c];
        }
        x[r] = sum / M[r][r];
    }
    return x;
}

// Fix 3: Volledige Gedempte Sinus-Fit (Levenberg-Marquardt) over ALLE samples
// Model: omega(t) = exp(-alpha * t) * (a * cos(w * t) + b * sin(w * t)) + c
function fitDampedSineLM(samples, initPeriodSec) {
    const n = samples.length;
    if (n < 20 || !initPeriodSec || initPeriodSec <= 0) return null;

    const t0Ms = samples[0].t;
    const ts = new Float64Array(n);
    const ys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        ts[i] = (samples[i].t - t0Ms) / 1000.0;
        ys[i] = samples[i].omega;
    }

    let w = (2.0 * Math.PI) / initPeriodSec;
    let alpha = 0.05;

    // Stap 1: Exacte lineaire startwaarden voor (a, b, c) bij gegeven (w, alpha)
    const A3 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const b3 = [0, 0, 0];
    for (let i = 0; i < n; i++) {
        const t = ts[i];
        const E = Math.exp(-alpha * t);
        const f0 = E * Math.cos(w * t);
        const f1 = E * Math.sin(w * t);
        const f2 = 1.0;
        const y = ys[i];

        A3[0][0] += f0 * f0; A3[0][1] += f0 * f1; A3[0][2] += f0 * f2;
        A3[1][1] += f1 * f1; A3[1][2] += f1 * f2;
        A3[2][2] += f2 * f2;
        b3[0] += f0 * y; b3[1] += f1 * y; b3[2] += f2 * y;
    }
    A3[1][0] = A3[0][1]; A3[2][0] = A3[0][2]; A3[2][1] = A3[1][2];

    const initLin = solveLinearSystem(A3, b3);
    if (!initLin) return null;
    let a = initLin[0], b = initLin[1], c = initLin[2];

    const evalSSE = (pa, pb, pw, palpha, pc) => {
        let sum = 0;
        for (let i = 0; i < n; i++) {
            const t = ts[i];
            const pred = Math.exp(-palpha * t) * (pa * Math.cos(pw * t) + pb * Math.sin(pw * t)) + pc;
            const r = ys[i] - pred;
            sum += r * r;
        }
        return sum;
    };

    let sse = evalSSE(a, b, w, alpha, c);
    let lambda = 1e-3;

    // Stap 2: Levenberg-Marquardt iteraties (convergeert doorgaans binnen 5-8 stappen)
    for (let iter = 0; iter < 15; iter++) {
        const JTJ = Array.from({ length: 5 }, () => new Array(5).fill(0));
        const JTr = new Array(5).fill(0);

        for (let i = 0; i < n; i++) {
            const t = ts[i];
            const E = Math.exp(-alpha * t);
            const C = Math.cos(w * t);
            const S = Math.sin(w * t);
            const u = a * C + b * S;
            const pred = E * u + c;
            const r = ys[i] - pred;

            const j0 = E * C;
            const j1 = E * S;
            const j2 = E * t * (-a * S + b * C);
            const j3 = -t * E * u;
            const j4 = 1.0;
            const J = [j0, j1, j2, j3, j4];

            for (let row = 0; row < 5; row++) {
                JTr[row] += J[row] * r;
                for (let col = row; col < 5; col++) {
                    JTJ[row][col] += J[row] * J[col];
                }
            }
        }

        for (let row = 0; row < 5; row++) {
            for (let col = 0; col < row; col++) JTJ[row][col] = JTJ[col][row];
            JTJ[row][row] += lambda * Math.max(JTJ[row][row], 1e-6);
        }

        const delta = solveLinearSystem(JTJ, JTr);
        if (!delta) {
            lambda = Math.min(1e6, lambda * 10.0);
            continue;
        }

        const a2 = a + delta[0];
        const b2 = b + delta[1];
        const w2 = w + delta[2];
        const alpha2 = Math.max(0.0, Math.min(3.0, alpha + delta[3]));
        const c2 = c + delta[4];

        if (w2 <= 1.5 || w2 >= 2.0 * Math.PI / MIN_PERIOD_SEC) {
            lambda = Math.min(1e6, lambda * 10.0);
            continue;
        }

        const sse2 = evalSSE(a2, b2, w2, alpha2, c2);
        if (sse2 < sse) {
            a = a2; b = b2; w = w2; alpha = alpha2; c = c2;
            sse = sse2;
            lambda = Math.max(1e-7, lambda * 0.3);
            if (Math.abs(delta[2]) < 1e-6 && Math.abs(delta[3]) < 1e-6) break;
        } else {
            lambda = Math.min(1e6, lambda * 5.0);
        }
    }

    const amp0 = Math.hypot(a, b);
    if (amp0 < PEAK_THRESHOLD * 0.5) return null;

    const rmse = Math.sqrt(sse / n);
    const fitResidual = rmse / amp0;

    // Exacte analytische dempingscorrectie: omega_0 = sqrt(omega_d^2 + alpha^2)
    const w0 = ENABLE_DAMPING_CORRECTION ? Math.sqrt(w * w + alpha * alpha) : w;
    const periodSec = (2.0 * Math.PI) / w0;

    if (periodSec < MIN_PERIOD_SEC || periodSec > MAX_PERIOD_SEC) return null;
    if (Math.abs(periodSec - initPeriodSec) / initPeriodSec > 0.08) return null;
    if (fitResidual > 0.35) return null;

    return { periodSec, fitResidual, alpha, amp0 };
}

function computeFallbackPeriodV5() {
    let fullCyclePeriods = [];

    for (let i = 1; i < risingCrossTimes.length; i++) {
        const p = (risingCrossTimes[i] - risingCrossTimes[i - 1]) / 1000.0;
        if (p >= MIN_PERIOD_SEC && p <= MAX_PERIOD_SEC) fullCyclePeriods.push(p);
    }

    for (let i = 1; i < fallingCrossTimes.length; i++) {
        const p = (fallingCrossTimes[i] - fallingCrossTimes[i - 1]) / 1000.0;
        if (p >= MIN_PERIOD_SEC && p <= MAX_PERIOD_SEC) fullCyclePeriods.push(p);
    }

    const sourceReadings = fullCyclePeriods.length >= 2 ? fullCyclePeriods : halfPeriodReadings;
    if (!sourceReadings || sourceReadings.length === 0) return null;

    if (sourceReadings.length <= 2) {
        return sourceReadings.reduce((a, b) => a + b, 0) / sourceReadings.length;
    }

    const sorted = [...sourceReadings].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const filtered = sorted.filter(p => Math.abs(p - median) / median < 0.05);
    const listToUse = filtered.length > 0 ? filtered : sorted;

    return listToUse.reduce((a, b) => a + b, 0) / listToUse.length;
}

function computeRobustMedianPeriodSec(risingMs, fallingMs) {
    const diffs = [];
    for (let i = 1; i < risingMs.length; i++) {
        const d = (risingMs[i] - risingMs[i - 1]) / 1000.0;
        if (d >= MIN_PERIOD_SEC && d <= MAX_PERIOD_SEC) diffs.push(d);
    }
    for (let i = 1; i < fallingMs.length; i++) {
        const d = (fallingMs[i] - fallingMs[i - 1]) / 1000.0;
        if (d >= MIN_PERIOD_SEC && d <= MAX_PERIOD_SEC) diffs.push(d);
    }
    if (diffs.length === 0) return null;
    diffs.sort((a, b) => a - b);
    return diffs[Math.floor(diffs.length / 2)];
}

// Uitslag uit de gyro: bij een sinus is de uitslag (rad) gelijk aan de hoeksnelheid gedeeld door ω.
// meanSqAmpRad2 is het gemiddelde van uitslag² over precies de samples die de fit gebruikt.
function computeSwingAmplitude(fitSamples, peakOmega, periodSec) {
    const w = 2.0 * Math.PI / periodSec;
    let sumSq = 0;
    for (const s of fitSamples) sumSq += s.omega * s.omega;
    return {
        meanSqAmpRad2: 2.0 * sumSq / fitSamples.length / (w * w),
        startAmpDeg: (peakOmega / w) * 180.0 / Math.PI
    };
}

// Rekent de gemeten periode om naar uitslag 0: T ≈ T₀·(1 + (3/8)·SPRING_SOFTENING·A²)
function correctPeriodForAmplitude(periodSec) {
    if (!periodSec || !lastFitDiagnostics || !lastFitDiagnostics.meanSqAmpRad2) return periodSec;
    return periodSec / (1.0 + 0.375 * SPRING_SOFTENING * lastFitDiagnostics.meanSqAmpRad2);
}

function computeHighPrecisionPeriod() {
    const timeline = buildCleanTimeline(rawGyroSamples);
    if (timeline.length < 15) {
        return computeFallbackPeriodV5();
    }

    const totalSec = (timeline[timeline.length - 1].t - timeline[0].t) / 1000.0;
    const sampleRateHz = totalSec > 0 ? Math.round((timeline.length - 1) / totalSec) : 0;

    // Projecteer alle 3 assen op de exacte 3D rotatie-as
    const projectedAll = projectToPrincipalAxis(timeline);

    // Fix v6.3: Snijd eventuele stilstand of handbeweging vóór het loslaten weg door te starten vanaf de hoogste piek
    let maxAbsW = 0;
    let peakIdx = 0;
    for (let i = 0; i < projectedAll.length; i++) {
        const aw = Math.abs(projectedAll[i].omega);
        if (aw > maxAbsW) {
            maxAbsW = aw;
            peakIdx = i;
        }
    }
    if (maxAbsW < PEAK_THRESHOLD * 1.2) {
        return null;
    }

    // Alleen bijsnijden als er na de hoofdpiek nog genoeg samples overblijven
    const projectedSamples = (projectedAll.length - peakIdx >= 20)
        ? projectedAll.slice(peakIdx)
        : projectedAll;

    // Stap 1: Ruwe nuldoorgangen vinden om een geheel aantal cycli af te bakenen
    const roughThresh = Math.max(PEAK_THRESHOLD, maxAbsW * 0.08);
    const pass1Crossings = detectRoughCrossings(projectedSamples, roughThresh);
    if (pass1Crossings.length < 3) {
        return computeFallbackPeriodV5();
    }

    // Stap 2: DC-bias verwijderen over een geheel aantal cycli
    const firstDir = pass1Crossings[0].direction;
    let lastSameDirCross = pass1Crossings[0];
    for (let i = pass1Crossings.length - 1; i >= 1; i--) {
        if (pass1Crossings[i].direction === firstDir) {
            lastSameDirCross = pass1Crossings[i];
            break;
        }
    }

    let dcSum = 0, dcCount = 0;
    for (let i = 0; i < projectedSamples.length; i++) {
        const st = projectedSamples[i].t;
        if (st >= pass1Crossings[0].approxTime && st <= lastSameDirCross.approxTime) {
            dcSum += projectedSamples[i].omega;
            dcCount++;
        }
    }
    const dcBias = dcCount > 10 ? (dcSum / dcCount) : 0;

    const cleanSamples = projectedSamples.map(s => ({
        t: s.t,
        omega: s.omega - dcBias
    }));

    // Stap 3: Nuldoorgangen detecteren en verfijnen
    const roughCrossings = detectRoughCrossings(cleanSamples, roughThresh);
    if (roughCrossings.length < 3) {
        return computeFallbackPeriodV5();
    }

    const roughHalfIntervals = [];
    for (let i = 1; i < roughCrossings.length; i++) {
        roughHalfIntervals.push(roughCrossings[i].approxTime - roughCrossings[i - 1].approxTime);
    }
    roughHalfIntervals.sort((a, b) => a - b);
    const estHalfPeriodMs = roughHalfIntervals[Math.floor(roughHalfIntervals.length / 2)] || 400.0;
    const effectiveWindowMs = Math.min(ZERO_CROSS_WINDOW_MS, estHalfPeriodMs * 0.32);

    const refinedCrossings = roughCrossings.map(rc => ({
        time: refineCrossingTimeOLS(cleanSamples, rc, effectiveWindowMs),
        direction: rc.direction
    }));

    // Stap 4: Sla de eerste inslingercyclus over en pak maximaal 5 schone cycli
    let skipCount = 0;
    if (refinedCrossings.length >= SETTLING_CROSSINGS_TO_SKIP + 5) {
        skipCount = SETTLING_CROSSINGS_TO_SKIP;
    } else if (refinedCrossings.length >= 5) {
        skipCount = 1;
    }

    let windowedCrossings = refinedCrossings.slice(skipCount, skipCount + TARGET_CLEAN_CROSSINGS);
    if (windowedCrossings.length < 3) {
        return computeFallbackPeriodV5();
    }

    // Fix v6.6: Knip sterk uitgedempte eindcycli af (< 35% van startpiek), met behoud van minimaal 4 schone cycli
    if (windowedCrossings.length > 9) {
        const halfPeaks = [];
        for (let m = 0; m < windowedCrossings.length - 1; m++) {
            const tA = windowedCrossings[m].time;
            const tB = windowedCrossings[m + 1].time;
            let peak = 0;
            for (let i = 0; i < cleanSamples.length; i++) {
                const st = cleanSamples[i].t;
                if (st >= tA && st <= tB) {
                    const aw = Math.abs(cleanSamples[i].omega);
                    if (aw > peak) peak = aw;
                }
            }
            halfPeaks.push(peak);
        }
        const refPeak = Math.max(halfPeaks[0] || 0, halfPeaks[1] || 0);
        if (refPeak > PEAK_THRESHOLD) {
            for (let m = 8; m < halfPeaks.length; m++) {
                if (halfPeaks[m] < refPeak * 0.35) {
                    windowedCrossings = windowedCrossings.slice(0, m + 1);
                    break;
                }
            }
        }
    }

    const cleanRising = [];
    const cleanFalling = [];
    for (let i = 0; i < windowedCrossings.length; i++) {
        if (windowedCrossings[i].direction === 1) cleanRising.push(windowedCrossings[i].time);
        else cleanFalling.push(windowedCrossings[i].time);
    }

    const fitRising = computeOLSSlopePeriodSec(cleanRising);
    const fitFalling = computeOLSSlopePeriodSec(cleanFalling);
    const medianPeriodSec = computeRobustMedianPeriodSec(cleanRising, cleanFalling);

    let initPeriodSec = null;
    if (fitRising && fitFalling) {
        initPeriodSec = (fitRising.periodSec * fitRising.weight + fitFalling.periodSec * fitFalling.weight) /
                        (fitRising.weight + fitFalling.weight);
    } else if (fitRising) {
        initPeriodSec = fitRising.periodSec;
    } else if (fitFalling) {
        initPeriodSec = fitFalling.periodSec;
    } else if (medianPeriodSec) {
        initPeriodSec = medianPeriodSec;
    } else {
        initPeriodSec = (estHalfPeriodMs * 2.0) / 1000.0;
    }

    if (!initPeriodSec || initPeriodSec < MIN_PERIOD_SEC || initPeriodSec > MAX_PERIOD_SEC) {
        return computeFallbackPeriodV5();
    }

    // Stap 5: Volledige Gedempte Sinus-Fit + automatische check op sub-harmonischen (T/2, T/3, T/4)
    const tWinStart = windowedCrossings[0].time;
    const tWinEnd = windowedCrossings[windowedCrossings.length - 1].time;
    const fitSamples = cleanSamples.filter(s => s.t >= tWinStart && s.t <= tWinEnd);
    const cyclesUsed = (windowedCrossings.length - 1) / 2.0;

    const candidates = [initPeriodSec];
    if (medianPeriodSec && Math.abs(medianPeriodSec - initPeriodSec) / initPeriodSec > 0.04) {
        candidates.push(medianPeriodSec);
    }

    let bestFit = null;
    for (const cand of candidates) {
        const fit = fitDampedSineLM(fitSamples, cand);
        if (fit && (!bestFit || fit.fitResidual < bestFit.fitResidual)) {
            bestFit = fit;
        }
    }

    if (!bestFit || bestFit.fitResidual > 0.05) {
        for (const div of [2, 3, 4, 0.5]) {
            const cand = initPeriodSec / div;
            if (cand >= MIN_PERIOD_SEC && cand <= MAX_PERIOD_SEC) {
                const fit = fitDampedSineLM(fitSamples, cand);
                if (fit && (!bestFit || fit.fitResidual < bestFit.fitResidual)) {
                    bestFit = fit;
                }
            }
        }
    }

    if (bestFit) {
        lastFitDiagnostics = {
            fitResidual: bestFit.fitResidual,
            sampleRateHz: sampleRateHz,
            cyclesUsed: cyclesUsed,
            method: 'LM-Sine',
            ...computeSwingAmplitude(fitSamples, maxAbsW, bestFit.periodSec)
        };
        return bestFit.periodSec;
    }

    lastFitDiagnostics = {
        fitResidual: null,
        sampleRateHz: sampleRateHz,
        cyclesUsed: cyclesUsed,
        method: 'OLS'
    };
    return medianPeriodSec || initPeriodSec;
}

// --- Fysica Model (Swingweight & Twistweight) ---
function calculateRacketMetrics(period) {
    lastMeasuredPeriodSec = period;
    if (valPeriod) {
        if (lastFitDiagnostics && lastFitDiagnostics.fitResidual !== null) {
            const fitPct = (lastFitDiagnostics.fitResidual * 100).toFixed(1);
            const ampTxt = lastFitDiagnostics.startAmpDeg ? ` · ${lastFitDiagnostics.startAmpDeg.toFixed(1)}°` : '';
            valPeriod.innerText = `${period.toFixed(4)}s (Fit ${fitPct}%${ampTxt})`;
        } else {
            valPeriod.innerText = `${period.toFixed(4)}s`;
        }
    }

    const m_kg = parseNumInput(racketMassInput.value, 305) / 1000.0;
    const bp_m = parseNumInput(racketBalanceInput.value, 32.0) / 100.0;
    const d_mach_m = machineAxisMm / 1000.0;
    const d_std_m = STANDARD_AXIS_CM / 100.0;

    const iTotal = KAPPA * Math.pow(period / (2 * Math.PI), 2);
    const iMach = Math.max(0, iTotal - I_0);

    if (currentMode === 'twist') {
        currentCalculatedTwist = iMach * 10000;
        valOverviewTW.innerText = currentCalculatedTwist.toFixed(1);
        return currentCalculatedTwist;
    }

    if (iMach <= 0.0001) {
        return null;
    }

    const distCmToMach = Math.abs(bp_m - d_mach_m);
    const iCm = Math.max(0, iMach - m_kg * Math.pow(distCmToMach, 2));
    const distCmToStd = Math.abs(bp_m - d_std_m);
    const iStd = iCm + m_kg * Math.pow(distCmToStd, 2);
    const iButt = iCm + m_kg * Math.pow(bp_m, 2);

    currentCalculatedSW = iStd * 10000;
    currentCalculatedIcm = iCm * 10000;
    currentCalculatedRecoil = iButt * 10000;

    if (valIcm) valIcm.innerText = currentCalculatedIcm.toFixed(1);
    if (valRecoil) valRecoil.innerText = currentCalculatedRecoil.toFixed(1);
    valOverviewSW.innerText = currentCalculatedSW.toFixed(1);

    return currentCalculatedSW;
}

function recalculateSubMetricsFromMean(meanVal) {
    if (currentMode === 'twist') {
        valOverviewTW.innerText = meanVal.toFixed(1);
        return;
    }
    const m_kg = parseNumInput(racketMassInput.value, 305) / 1000.0;
    const bp_m = parseNumInput(racketBalanceInput.value, 32.0) / 100.0;
    const d_std_m = STANDARD_AXIS_CM / 100.0;

    const iStd = meanVal / 10000;
    const distCmToStd = Math.abs(bp_m - d_std_m);
    const iCm = Math.max(0, iStd - m_kg * Math.pow(distCmToStd, 2));
    const iButt = iCm + m_kg * Math.pow(bp_m, 2);

    currentCalculatedIcm = iCm * 10000;
    currentCalculatedRecoil = iButt * 10000;

    if (valIcm) valIcm.innerText = currentCalculatedIcm.toFixed(1);
    if (valRecoil) valRecoil.innerText = currentCalculatedRecoil.toFixed(1);
    valOverviewSW.innerText = meanVal.toFixed(1);
}

function recalcDerivedMetrics(r) {
    if (r.sw > 0 && r.mass > 0 && r.balance > 0) {
        const m_kg = r.mass / 1000.0;
        const bp_m = r.balance / 100.0;
        const d_std_m = 10.0 / 100.0;
        const iStd = r.sw / 10000;
        const distCmToStd = Math.abs(bp_m - d_std_m);
        const iCm = Math.max(0, iStd - m_kg * Math.pow(distCmToStd, 2));
        const iButt = iCm + m_kg * Math.pow(bp_m, 2);
        r.icm = parseFloat((iCm * 10000).toFixed(1));
        r.recoil = parseFloat((iButt * 10000).toFixed(1));
    }
}

function promptManualInput() {
    const defaultVal = currentMode === 'sw' ? "0.8489" : "0.4160";
    const modeName = currentMode === 'sw' ? t('swTitle') : t('twTitle');
    const hint = currentMode === 'sw' ? "~0.80 - 0.90s" : "~0.38 - 0.45s";

    const input = prompt(`${t('manualPrompt')} ${modeName}\n${t('manualPromptDesc')} (${hint}):`, defaultVal);
    if (input) {
        const parsed = parseNumInput(input, -1);
        if (parsed > 0) {
            const calculatedVal = calculateRacketMetrics(parsed);
            if (calculatedVal !== null) {
                addMeasurementToGroup(calculatedVal);
            }
        }
    }
}

function updateUIState(state) {
    if (!mainActionBtn) return;
    mainActionBtn.dataset.state = state;
    const modeLabel = currentMode === 'sw' ? 'SW' : 'TWIST';
    switch (state) {
        case 'ready_to_measure':
            mainActionBtn.textContent = `Start ${modeLabel}`;
            mainActionBtn.classList.add('active-measure');
            mainActionBtn.classList.remove('disabled');
            if (statusMessage) statusMessage.innerText = t('tapStart');
            break;
        case 'preparing':
            mainActionBtn.textContent = "Houd klaar...";
            mainActionBtn.classList.add('disabled');
            mainActionBtn.classList.remove('active-measure');
            break;
        case 'monitoring':
            mainActionBtn.textContent = "Monitoren...";
            mainActionBtn.classList.add('disabled');
            mainActionBtn.classList.remove('active-measure');
            if (statusMessage) statusMessage.innerText = "Klaar! Laat nu los vanaf aanslag...";
            break;
        case 'recording':
            mainActionBtn.textContent = `${modeLabel} meten...`;
            mainActionBtn.classList.add('disabled');
            mainActionBtn.classList.remove('active-measure');
            if (statusMessage) statusMessage.innerText = `${t('recording')} (0/${TARGET_CLEAN_CYCLES})`;
            break;
        case 'stopping':
            mainActionBtn.textContent = 'OK';
            mainActionBtn.classList.add('disabled');
            if (statusMessage) statusMessage.innerText = `${t('stopping')} ${currentCountdown}s`;
            break;
        case 'error':
            mainActionBtn.textContent = t('manualInputBtn');
            mainActionBtn.classList.remove('disabled', 'active-measure');
            break;
    }
}

// --- HOOFDMETING WORKFLOW: 3s AFTELEN -> MONITOREN -> 10-CYCLI METING ---
function startMeasurementWorkflow() {
    if (isMeasuring || isMonitoringRelease || mainActionBtn.dataset.state === 'preparing') return;

    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        DeviceMotionEvent.requestPermission().catch(() => {});
    }

    updateUIState('preparing');
    let prepCountdown = Math.ceil(PREP_DURATION_SEC);
    if (statusMessage) statusMessage.innerText = `${t('prepText')} ${prepCountdown}s...`;

    clearInterval(countdownIntervalId);
    clearTimeout(measurementTimeoutId);

    countdownIntervalId = setInterval(() => {
        prepCountdown--;
        if (prepCountdown > 0) {
            if (statusMessage) statusMessage.innerText = `${t('prepText')} ${prepCountdown}s...`;
        } else {
            clearInterval(countdownIntervalId);

            resetGyroTracking();
            isMeasuring = false;
            isMonitoringRelease = true;
            updateUIState('monitoring');

            let finishHandled = false;
            const finalizeRacketMeasurement = () => {
                if (finishHandled) return;
                finishHandled = true;
                isMeasuring = false;
                isMonitoringRelease = false;
                activeFinishCallback = null;
                onReleaseDetectedCallback = null;
                clearTimeout(measurementTimeoutId);

                const rawPeriod = computeHighPrecisionPeriod();
                const avgPeriod = calAmpCorrected ? correctPeriodForAmplitude(rawPeriod) : rawPeriod;
                if (!avgPeriod) {
                    if (statusMessage) statusMessage.innerText = t('errQuiet');
                    updateUIState('ready_to_measure');
                    return;
                }

                const val = calculateRacketMetrics(avgPeriod);
                if (val === null) {
                    if (statusMessage) statusMessage.innerText = t('errQuiet');
                    updateUIState('ready_to_measure');
                    return;
                }

                // Bewaar de Fit-kwaliteit bij deze meting (blokkeert nooit, markeert wel buitenbeentjes)
                const fitStatus = (lastFitDiagnostics && lastFitDiagnostics.method === 'LM-Sine' && lastFitDiagnostics.fitResidual !== null)
                    ? lastFitDiagnostics.fitResidual
                    : 'failed';

                addMeasurementToGroup(val, fitStatus);
                updateUIState('stopping');
                startCountdown();
            };

            activeFinishCallback = finalizeRacketMeasurement;

            // Zodra loslaten gedetecteerd wordt: start 10-cycli meting en vervang monitor-timeout
            onReleaseDetectedCallback = () => {
                clearTimeout(measurementTimeoutId);
                updateUIState('recording');
                measurementTimeoutId = setTimeout(finalizeRacketMeasurement, RECORD_DURATION_SEC * 1000);
            };

            // Veiligheidstimeout als er binnen 10s na het aftellen niet wordt losgelaten
            measurementTimeoutId = setTimeout(finalizeRacketMeasurement, MONITOR_TIMEOUT_SEC * 1000);
        }
    }, 1000);
}

function startCountdown() {
    currentCountdown = Math.ceil(WAIT_DURATION_SEC);
    clearInterval(countdownIntervalId);
    countdownIntervalId = setInterval(() => {
        currentCountdown--;
        if (currentCountdown <= 0) {
            clearInterval(countdownIntervalId);
            updateUIState('ready_to_measure');
        } else {
            if (statusMessage) statusMessage.innerText = `${t('stopping')} ${currentCountdown}s...`;
        }
    }, 1000);
}

function addMeasurementToGroup(value, fitStatus = null) {
    const valList = currentMode === 'sw' ? swMeasurements : twistMeasurements;
    const fitList = currentMode === 'sw' ? swFitHistory : twistFitHistory;

    // Houd beide lijsten altijd gelijk in lengte (ook na laden uit database of handmatige invoer)
    while (fitList.length < valList.length) fitList.push(null);

    valList.push(value);
    fitList.push(fitStatus);
    updateMeasurementGroupDisplay();
}

window.deleteSingleMeasurement = function(index) {
    const valList = currentMode === 'sw' ? swMeasurements : twistMeasurements;
    const fitList = currentMode === 'sw' ? swFitHistory : twistFitHistory;

    valList.splice(index, 1);
    if (index < fitList.length) fitList.splice(index, 1);
    updateMeasurementGroupDisplay();
};

function updateMeasurementGroupDisplay() {
    const list = currentMode === 'sw' ? swMeasurements : twistMeasurements;
    const count = list.length;
    if (groupCount) groupCount.innerText = count;

    if (count === 0) {
        if (groupMean) groupMean.innerText = '-';
        if (groupDifference) groupDifference.innerText = '-';
        if (currentDisplayValue) currentDisplayValue.innerText = '0.0';
        if (measurementList) measurementList.innerHTML = '';
        if (valPeriod) valPeriod.innerText = '-';
        if (currentMode === 'sw') {
            currentCalculatedSW = 0;
            if (valOverviewSW) valOverviewSW.innerText = '-';
            if (valIcm) valIcm.innerText = '-';
            if (valRecoil) valRecoil.innerText = '-';
        } else {
            currentCalculatedTwist = 0;
            if (valOverviewTW) valOverviewTW.innerText = '-';
            if (valIcm) valIcm.innerText = '-';
            if (valRecoil) valRecoil.innerText = '-';
        }
        return;
    }

    const sum = list.reduce((a, b) => a + b, 0);
    const mean = sum / count;
    if (groupMean) groupMean.innerText = mean.toFixed(1);

    const lastValue = list[list.length - 1];
    const difference = lastValue - mean;
    if (groupDifference) groupDifference.innerText = (difference >= 0 ? '+' : '') + difference.toFixed(1);
    if (currentDisplayValue) currentDisplayValue.innerText = lastValue.toFixed(1);

    recalculateSubMetricsFromMean(mean);
    displayMeasurementsInList(mean);
}

function displayMeasurementsInList(currentMean) {
    if (!measurementList) return;
    measurementList.innerHTML = '';
    const list = currentMode === 'sw' ? swMeasurements : twistMeasurements;
    const fitList = currentMode === 'sw' ? swFitHistory : twistFitHistory;
    const prefix = currentMode === 'sw' ? 'SW' : 'TW';

    // Bereken mediaan zodat één enkele uitschieter niet de rest van de reeks als buitenbeentje markeert
    const sorted = [...list].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const medianVal = sorted.length % 2 === 0
        ? (sorted[mid - 1] + sorted[mid]) / 2.0
        : sorted[mid];

    list.forEach((val, index) => {
        const item = document.createElement('div');
        item.classList.add('measurement-item');

        const fitVal = fitList[index] !== undefined ? fitList[index] : null;
        const isBadFit = (fitVal === 'failed') || (typeof fitVal === 'number' && fitVal > FIT_WARNING_THRESHOLD);
        const isValueOutlier = (list.length >= 3 && Math.abs(val - medianVal) > OUTLIER_SW_DIFF_THRESHOLD) ||
                               (list.length === 2 && Math.abs(list[0] - list[1]) > 3.0);
        const isOutlier = isBadFit || isValueOutlier;

        if (isOutlier) {
            item.style.borderLeft = '3px solid #ff5252';
            item.style.background = 'rgba(255, 82, 82, 0.12)';
        }

        let fitBadge = '';
        if (fitVal === 'failed') {
            fitBadge = `<span style="font-size:10px; margin-left:6px; color:#ff6b6b;">Geen schone sinus</span>`;
        } else if (typeof fitVal === 'number') {
            fitBadge = `<span style="font-size:10px; margin-left:6px; color:${isBadFit ? '#ff6b6b' : 'var(--dark-text-secondary)'};">Fit ${(fitVal * 100).toFixed(1)}%</span>`;
        }

        const outlierBadge = isOutlier
            ? `<span style="font-size:10px; margin-left:6px; padding:1px 5px; border-radius:4px; background:rgba(255,82,82,0.22); color:#ff6b6b; font-weight:700;">⚠️ Buitenbeentje</span>`
            : '';

        item.innerHTML = `
            <span style="display:flex; align-items:center; flex-wrap:wrap;">
                <strong>${prefix}</strong> #${index + 1}${fitBadge}${outlierBadge}
            </span>
            <span style="display:flex; align-items:center; gap:8px;">
                <span class="${isOutlier ? 'outlier' : ''}" style="${isOutlier ? 'color:#ff6b6b; font-weight:700;' : ''}">
                    ${val.toFixed(1)} <small style="font-size:10px; color:var(--dark-text-secondary)">kg·cm²</small>
                </span>
                <button type="button" onclick="deleteSingleMeasurement(${index})" title="Verwijder meting"
                    style="background:rgba(255,255,255,0.08); border:none; color:var(--dark-text-secondary); width:24px; height:24px; border-radius:6px; font-size:15px; line-height:1; cursor:pointer; display:inline-flex; align-items:center; justify-content:center;">&times;</button>
            </span>
        `;
        measurementList.appendChild(item);
    });
}

// --- 2-STAVEN KALIBRATIE MET TELEFOON (STAAF 1 & STAAF 2: 3s -> MONITOREN -> 10 CYCLI) ---
function computeSingleRodInertia(massG, rawLength, rawOffset) {
    const L_m = rawLength > 100 ? rawLength / 1000.0 : rawLength / 100.0;
    const d_m = (rawLength > 100 || rawOffset > 40) ? rawOffset / 1000.0 : rawOffset / 100.0;
    const m_kg = massG / 1000.0;
    return (1.0 / 12.0) * m_kg * (L_m ** 2) + m_kg * (d_m ** 2);
}

function startRodCalibrationMeasurement(rodNumber, btnElement) {
    if (isMeasuring || isMonitoringRelease) return;

    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        DeviceMotionEvent.requestPermission().catch(() => {});
    }

    const originalText = rodNumber === 1 ? t('calT1Btn') : t('calT2Btn');
    const calRecordSec = RECORD_DURATION_SEC;
    let prep = Math.ceil(PREP_DURATION_SEC);
    btnElement.disabled = true;
    btnElement.style.backgroundColor = "var(--brand-green)";
    btnElement.style.color = "var(--brand-navy-dark)";
    btnElement.innerText = `${t('prepText')} ${prep}s...`;

    const prepInterval = setInterval(() => {
        prep--;
        if (prep > 0) {
            btnElement.innerText = `${t('prepText')} ${prep}s...`;
        } else {
            clearInterval(prepInterval);
            btnElement.style.backgroundColor = "var(--brand-green)";
            btnElement.style.color = "var(--brand-navy-dark)";
            btnElement.innerText = "Monitoren... Laat nu los!";

            resetGyroTracking();
            isMeasuring = false;
            isMonitoringRelease = true;

            let calFinishHandled = false;
            let calTimeoutId = null;

            const rejectCalSwing = (msg) => {
                btnElement.innerText = msg;
                btnElement.style.backgroundColor = "var(--red-outlier)";
                btnElement.style.color = "#fff";
                setTimeout(() => {
                    btnElement.innerText = originalText;
                    btnElement.style.backgroundColor = "var(--brand-teal)";
                    btnElement.style.color = "#fff";
                }, 2600);
            };

            const finalizeRodMeasurement = () => {
                if (calFinishHandled) return;
                calFinishHandled = true;
                isMeasuring = false;
                isMonitoringRelease = false;
                activeFinishCallback = null;
                onReleaseDetectedCallback = null;
                clearTimeout(calTimeoutId);
                btnElement.disabled = false;

                const avgPeriod = correctPeriodForAmplitude(computeHighPrecisionPeriod());
                if (!avgPeriod) {
                    rejectCalSwing(t('errQuiet'));
                    return;
                }

                const hasCleanFit = lastFitDiagnostics &&
                                    lastFitDiagnostics.method === 'LM-Sine' &&
                                    lastFitDiagnostics.fitResidual !== null &&
                                    lastFitDiagnostics.fitResidual <= 0.06;

                if (!hasCleanFit) {
                    const fitInfo = (lastFitDiagnostics && lastFitDiagnostics.fitResidual !== null)
                        ? `Fit ${(lastFitDiagnostics.fitResidual * 100).toFixed(1)}%`
                        : 'Geen schone sinus';
                    rejectCalSwing(`Ongeldig (${fitInfo}) - opnieuw`);
                    return;
                }

                const targetList = rodNumber === 1 ? calReadingsT1 : calReadingsT2;
                if (targetList.length > 0) {
                    const prevMean = targetList.reduce((a, b) => a + b, 0) / targetList.length;
                    if (Math.abs(avgPeriod - prevMean) / prevMean > 0.08) {
                        rejectCalSwing(`Uitschieter (${avgPeriod.toFixed(4)}s) genegeerd`);
                        return;
                    }
                }

                const fitPct = (lastFitDiagnostics.fitResidual * 100).toFixed(1);
                const detailTag = `${targetList.length + 1}x | ${avgPeriod.toFixed(4)}s (Fit ${fitPct}%)`;

                if (rodNumber === 1) {
                    calReadingsT1.push(avgPeriod);
                    tempT1 = calReadingsT1.reduce((a, b) => a + b, 0) / calReadingsT1.length;
                    if (calT1Display) calT1Display.innerText = `${tempT1.toFixed(4)} s`;
                    if (calCount1Badge) calCount1Badge.innerText = detailTag;
                } else {
                    calReadingsT2.push(avgPeriod);
                    tempT2 = calReadingsT2.reduce((a, b) => a + b, 0) / calReadingsT2.length;
                    if (calT2Display) calT2Display.innerText = `${tempT2.toFixed(4)} s`;
                    if (calCount2Badge) calCount2Badge.innerText = detailTag;
                }

                btnElement.innerText = originalText;
                btnElement.style.backgroundColor = "var(--brand-teal)";
                btnElement.style.color = "#fff";

                const result = processCalibrationCalculations();
                if (result && result.valid && tempT1 && tempT2) {
                    KAPPA = result.kappa;
                    I_0 = result.i0;
                    localStorage.setItem('cal_kappa', KAPPA);
                    localStorage.setItem('cal_i0', I_0);
                    markCalibrationAmpCorrected();
                    updateSettingsCalDisplay();
                }
            };

            activeFinishCallback = finalizeRodMeasurement;

            onReleaseDetectedCallback = () => {
                clearTimeout(calTimeoutId);
                btnElement.style.backgroundColor = "var(--brand-navy-dark)";
                btnElement.style.color = "#fff";
                btnElement.innerText = `${t('recording')} (${TARGET_CLEAN_CYCLES} cycli)`;
                calTimeoutId = setTimeout(finalizeRodMeasurement, calRecordSec * 1000);
            };

            calTimeoutId = setTimeout(finalizeRodMeasurement, MONITOR_TIMEOUT_SEC * 1000);
        }
    }, 1000);
}

function saveRodInputsToStorage() {
    if (calRod1Mass && calRod1Mass.value) localStorage.setItem('cal_rod1_mass', parseNumInput(calRod1Mass.value, 159.0));
    if (calRod1Length && calRod1Length.value) localStorage.setItem('cal_rod1_length_mm', parseNumInput(calRod1Length.value, 500));
    if (calRod1Offset && calRod1Offset.value) localStorage.setItem('cal_rod1_offset_mm', parseNumInput(calRod1Offset.value, 267.5));

    if (calRod2Mass && calRod2Mass.value) localStorage.setItem('cal_rod2_mass', parseNumInput(calRod2Mass.value, 448.7));
    if (calRod2Length && calRod2Length.value) localStorage.setItem('cal_rod2_length_mm', parseNumInput(calRod2Length.value, 500));
    if (calRod2Offset && calRod2Offset.value) localStorage.setItem('cal_rod2_offset_mm', parseNumInput(calRod2Offset.value, 267.5));
}

function processCalibrationCalculations() {
    const m1 = parseNumInput(calRod1Mass ? calRod1Mass.value : savedRod1Mass, 159.0);
    const l1 = parseNumInput(calRod1Length ? calRod1Length.value : savedRod1LengthMm, 500.0);
    const d1 = parseNumInput(calRod1Offset ? calRod1Offset.value : savedRod1OffsetMm, 267.5);

    const m2 = parseNumInput(calRod2Mass ? calRod2Mass.value : savedRod2Mass, 448.7);
    const l2 = parseNumInput(calRod2Length ? calRod2Length.value : savedRod2LengthMm, 500.0);
    const d2 = parseNumInput(calRod2Offset ? calRod2Offset.value : savedRod2OffsetMm, 267.5);

    const iRod1 = computeSingleRodInertia(m1, l1, d1);
    const iRod2 = computeSingleRodInertia(m2, l2, d2);

    if (calRod1InertiaInfo) {
        calRod1InertiaInfo.innerText = `Traagheid Staaf 1 (I_staaf1): ${(iRod1 * 10000).toFixed(1)} kg·cm²`;
    }
    if (calRod2InertiaInfo) {
        calRod2InertiaInfo.innerText = `Traagheid Staaf 2 (I_staaf2): ${(iRod2 * 10000).toFixed(1)} kg·cm²`;
    }

    if (tempT1 && tempT2 && tempT1 > 0 && tempT2 > 0) {
        const factor1 = (tempT1 / (2 * Math.PI)) ** 2;
        const factor2 = (tempT2 / (2 * Math.PI)) ** 2;

        if (Math.abs(factor2 - factor1) > 1e-6 && Math.abs(iRod2 - iRod1) > 1e-6) {
            const calculatedKappa = (iRod2 - iRod1) / (factor2 - factor1);
            const rawI0 = calculatedKappa * factor1 - iRod1;
            const calculatedI0 = Math.max(0.00001, rawI0);

            // Fysische grenscheck: voorkom opslaan van onmogelijke waarden
            const isPlausible = calculatedKappa > 0.2 && calculatedKappa < 20.0 && rawI0 > -0.001 && rawI0 < 0.015;

            if (calculatedKappa > 0) {
                if (calInputKappa) calInputKappa.value = calculatedKappa.toFixed(4);
                if (calInputI0) calInputI0.value = calculatedI0.toFixed(5);
                if (calStatusHint) {
                    if (!isPlausible) {
                        calStatusHint.innerText = `⚠️ Onrealistische kalibratie (κ=${calculatedKappa.toFixed(2)}, I₀=${rawI0.toFixed(5)}). Reset en meet beide staven opnieuw.`;
                    } else if (rawI0 < 0) {
                        calStatusHint.innerText = `⚠️ Let op: I₀ kwam licht negatief uit (${rawI0.toFixed(5)}). Controleer offset en waterpas.`;
                    } else {
                        calStatusHint.innerText = `✅ 2-Staven kalibratie compleet & actief! κ = ${calculatedKappa.toFixed(4)} | I₀ = ${calculatedI0.toFixed(5)} (${(calculatedI0 * 10000).toFixed(1)} kg·cm²)`;
                    }
                }
                return { kappa: calculatedKappa, i0: calculatedI0, valid: isPlausible };
            }
        }
    }

    if ((tempT1 && tempT1 > 0) || (tempT2 && tempT2 > 0)) {
        let activeI0 = parseNumInput(calInputI0 ? calInputI0.value : I_0, DEFAULT_I0);
        if (activeI0 < 0 || activeI0 > 0.015) {
            activeI0 = DEFAULT_I0;
            if (calInputI0) calInputI0.value = DEFAULT_I0.toFixed(5);
        }
        const usedT = tempT1 || tempT2;
        const usedIRod = tempT1 ? iRod1 : iRod2;
        const rodLabel = tempT1 ? "Staaf 1" : "Staaf 2";

        const factor = (usedT / (2 * Math.PI)) ** 2;
        const calculatedKappa = (usedIRod + activeI0) / factor;

        if (calculatedKappa > 0) {
            if (calInputKappa) calInputKappa.value = calculatedKappa.toFixed(4);
            if (calStatusHint) {
                calStatusHint.innerText = `ℹ️ Alleen ${rodLabel} gemeten (κ berekend met I₀=${activeI0.toFixed(5)}). Meet ook de andere staaf om I₀ exact te bepalen!`;
            }
            return { kappa: calculatedKappa, i0: activeI0, valid: true };
        }
    }

    return null;
}

// --- Database & Racket Opslag ---
function saveCurrentRacketToDB() {
    const name = racketNameInput.value.trim() || `Racket #${racketDatabase.length + 1}`;
    const meanSW = swMeasurements.length > 0 ? (swMeasurements.reduce((a, b) => a + b, 0) / swMeasurements.length) : currentCalculatedSW;
    const meanTwist = twistMeasurements.length > 0 ? (twistMeasurements.reduce((a, b) => a + b, 0) / twistMeasurements.length) : currentCalculatedTwist;

    if (meanSW <= 0 && meanTwist <= 0) {
        alert(t('alertNoData'));
        return;
    }

    const existingIndex = racketDatabase.findIndex(r => r.name.toLowerCase() === name.toLowerCase());
    let racketEntry;

    if (existingIndex >= 0) {
        racketEntry = racketDatabase[existingIndex];
        racketEntry.mass = parseNumInput(racketMassInput.value, 305);
        racketEntry.balance = parseNumInput(racketBalanceInput.value, 32.0);
        if (meanSW > 0) racketEntry.sw = parseFloat(meanSW.toFixed(1));
        if (meanTwist > 0) racketEntry.twist = parseFloat(meanTwist.toFixed(1));
        racketEntry.icm = parseFloat(currentCalculatedIcm.toFixed(1));
        racketEntry.recoil = parseFloat(currentCalculatedRecoil.toFixed(1));
        racketEntry.swMeasurements = [...swMeasurements];
        racketEntry.twistMeasurements = [...twistMeasurements];
        racketDatabase[existingIndex] = racketEntry;
    } else {
        racketEntry = {
            id: Date.now(),
            name: name,
            stringName: "", 
            mass: parseNumInput(racketMassInput.value, 305),
            balance: parseNumInput(racketBalanceInput.value, 32.0),
            stringMainProfile: 'poly_std',
            stringCrossProfile: 'poly_std',
            tensionMain: 24.0,
            tensionCross: 23.0,
            sw: meanSW > 0 ? parseFloat(meanSW.toFixed(1)) : 0,
            twist: meanTwist > 0 ? parseFloat(meanTwist.toFixed(1)) : 0,
            icm: parseFloat(currentCalculatedIcm.toFixed(1)),
            recoil: parseFloat(currentCalculatedRecoil.toFixed(1)),
            swMeasurements: [...swMeasurements],
            twistMeasurements: [...twistMeasurements],
            date: new Date().toLocaleDateString()
        };
        racketDatabase.unshift(racketEntry);
    }

    localStorage.setItem('racket_db', JSON.stringify(racketDatabase));
    renderDatabase();
    alert(`"${name}" ${t('alertSaved')}`);
}

function renderDatabase() {
    if (!databaseList) return;
    databaseList.innerHTML = '';
    aiSelectRacket.innerHTML = `<option value="">${t('dbEmptyOption')}</option>`;

    racketDatabase.forEach(racket => {
        const card = document.createElement('div');
        card.classList.add('db-card');
        card.innerHTML = `
            <div onclick="openRacketModal(${racket.id})" style="flex:1;">
                <div class="db-card-title">${racket.name}</div>
                <div class="db-card-sub">${racket.mass}g | ${racket.balance}cm | SW: ${racket.sw || '-'} | TW: ${racket.twist || '-'}</div>
            </div>
            <div style="display:flex; align-items:center;">
                <span class="db-card-sw" onclick="openRacketModal(${racket.id})">${racket.sw || racket.twist}</span>
                <button class="db-delete-btn" onclick="event.stopPropagation(); deleteRacket(${racket.id})">&times;</button>
            </div>
        `;
        databaseList.appendChild(card);
        aiSelectRacket.add(new Option(`${racket.name} (${racket.mass}g / ${racket.sw || '-'} SW)`, racket.id));
    });
}

window.deleteRacket = function(id) {
    if (confirm(t('confirmDel'))) {
        racketDatabase = racketDatabase.filter(r => r.id !== id);
        localStorage.setItem('racket_db', JSON.stringify(racketDatabase));
        renderDatabase();
    }
};

function populateStringDropdowns() {
    modalSelectMain.innerHTML = '';
    modalSelectCross.innerHTML = '';
    STRING_PROFILES.forEach(profile => {
        modalSelectMain.add(new Option(profile.label, profile.id));
        modalSelectCross.add(new Option(profile.label, profile.id));
    });
}

window.openRacketModal = function(id) {
    activeModalRacketId = id;
    const r = racketDatabase.find(item => item.id === id);
    if (!r) return;

    modalRacketNameInput.value = r.name; 
    modalMassInput.value = r.mass || '';
    modalBalanceInput.value = r.balance || '';
    modalSWInput.value = r.sw || '';
    modalTwistInput.value = r.twist || '';

    modalStringNameInput.value = r.stringName || ''; 
    modalSelectMain.value = r.stringMainProfile || 'poly_std';
    modalSelectCross.value = r.stringCrossProfile || 'poly_std';
    modalTensionMain.value = r.tensionMain || 24.0;
    modalTensionCross.value = r.tensionCross || 23.0;

    isStrungMeasured = true;
    btnToggleStrungState.innerText = t('modalStrung');
    updateStrungConversion(r);

    racketDetailModal.classList.add('active');
};

function getCombinedStringProfile(mainId, crossId) {
    const p1 = STRING_PROFILES.find(p => p.id === mainId) || STRING_PROFILES[0];
    const p2 = STRING_PROFILES.find(p => p.id === crossId) || STRING_PROFILES[0];

    return {
        mass: (p1.mass * 0.5) + (p2.mass * 0.5),
        balShift: (p1.balShift * 0.5) + (p2.balShift * 0.5),
        swAdd: (p1.swAdd * 0.5) + (p2.swAdd * 0.5)
    };
}

function updateStrungConversion(r) {
    const profile = getCombinedStringProfile(modalSelectMain.value, modalSelectCross.value);
    
    if (isStrungMeasured) {
        const uMass = (r.mass - profile.mass).toFixed(1);
        const uBal = (r.balance - profile.balShift).toFixed(1);
        const uSW = r.sw ? (r.sw - profile.swAdd).toFixed(1) : '-';
        strungConversionDisplay.innerHTML = `${t('strungEst')}: <strong>${uMass}g | ${uBal}cm | ${uSW} SW</strong> (-${profile.mass.toFixed(1)}g)`;
    } else {
        const sMass = (r.mass + profile.mass).toFixed(1);
        const sBal = (r.balance + profile.balShift).toFixed(1);
        const sSW = r.sw ? (r.sw + profile.swAdd).toFixed(1) : '-';
        strungConversionDisplay.innerHTML = `${t('unstrungEst')}: <strong>${sMass}g | ${sBal}cm | ${sSW} SW</strong> (+${profile.mass.toFixed(1)}g)`;
    }
}

// --- CSV Import Functionaliteit ---
if (btnImportCSV && csvFileInput) {
    btnImportCSV.addEventListener('click', () => {
        csvFileInput.click();
    });

    csvFileInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = function(event) {
            const text = event.target.result;
            parseAndImportCSV(text);
        };
        reader.readAsText(file);
        csvFileInput.value = '';
    });
}

function parseAndImportCSV(csvText) {
    const lines = csvText.split('\n');
    if (lines.length < 2) {
        alert("Het CSV-bestand is leeg of heeft een ongeldig formaat.");
        return;
    }

    let importedCount = 0;

    for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;

        const row = [];
        let inQuotes = false;
        let entry = '';
        for (let char of line) {
            if (char === '"') {
                inQuotes = !inQuotes;
            } else if (char === ',' && !inQuotes) {
                row.push(entry);
                entry = '';
            } else {
                entry += char;
            }
        }
        row.push(entry);

        if (row.length >= 8) {
            const name = row[0].replace(/^"|"$/g, '').trim();
            const stringName = row[1] ? row[1].replace(/^"|"$/g, '').trim() : "";
            const mass = parseFloat(row[2]) || 300;
            const balance = parseFloat(row[3]) || 32.0;
            const stringMainProfile = row[4] ? row[4].replace(/^"|"$/g, '').trim() : 'poly_std';
            const tensionMain = parseFloat(row[5]) || 24.0;
            const stringCrossProfile = row[6] ? row[6].replace(/^"|"$/g, '').trim() : 'poly_std';
            const tensionCross = parseFloat(row[7]) || 23.0;
            const sw = parseFloat(row[8]) || 0;
            const twist = parseFloat(row[9]) || 0;
            const icm = parseFloat(row[10]) || 0;
            const recoil = parseFloat(row[11]) || 0;
            const date = row[12] ? row[12].replace(/^"|"$/g, '').trim() : new Date().toLocaleDateString();

            const newRacket = {
                id: Date.now() + Math.random(),
                name: name || "Geïmporteerd Racket",
                stringName: stringName,
                mass: mass,
                balance: balance,
                stringMainProfile: stringMainProfile,
                stringCrossProfile: stringCrossProfile,
                tensionMain: tensionMain,
                tensionCross: tensionCross,
                sw: sw,
                twist: twist,
                icm: icm,
                recoil: recoil,
                swMeasurements: sw > 0 ? [sw] : [],
                twistMeasurements: twist > 0 ? [twist] : [],
                date: date
            };

            racketDatabase.push(newRacket);
            importedCount++;
        }
    }

    if (importedCount > 0) {
        localStorage.setItem('racket_db', JSON.stringify(racketDatabase));
        renderDatabase();
        alert(`Succesvol ${importedCount} racket(s) geïmporteerd!`);
    } else {
        alert("Er konden geen geldige rackets uit het bestand worden gelezen.");
    }
}

// --- GEMINI LIVE AI TUNING ENGINE ---
async function callGeminiAPI(promptText) {
    if (!geminiApiKey) {
        appendChatMessage('ai', '⚠️ Vul eerst je Gemini API Key in via de Settings pagina.');
        return;
    }

    const systemPrompt = `
    [TAAL INSTRUCTIE]: ${translations[currentLang].aiInstruction}
    
    Belangrijke communicatieregels:
    1. GEBRUIK NOOIT wiskundige codes, LaTeX, of symbolen zoals $, \\Delta, of ^2.
    2. Spreek in simpele, enthousiaste Jip-en-Janneketaal. Geen robot-achtige zinnen.
    3. PAS JE STRUCTUUR AAN OP DE VRAAG:
       - Simpele/feitelijke vraag: Geef een heel kort, direct antwoord en stel een wedervraag.
       - Complexe tuning-vraag: Structureer met emoji's ('Conclusie', 'Uitleg', 'Opties').
    4. Je krijgt onzichtbaar de database mee in het blok [VERBORGEN DATA]. Behandel dit als parate kennis! Zeg NOOIT "In jouw data zie ik...", maar zeg gewoon "Jouw Racket 1 heeft een...".

    [NIEUWE SUPERKRACHT: DATABASE UPDATEN]
    Als de klant jou vraagt om de NAAM, MASSA, BALANS, SW, TW of BESPANNING (merk/kilo's) aan te passen, update jij de database op de achtergrond!
    Om dit te doen, schrijf je helemaal aan het einde van je antwoord EXACT dit JSON blok (vervang de waardes):
    <UPDATE_DB>
    {
      "id": 123456789,
      "name": "Nieuwe Naam",
      "stringName": "Babolat RPM Blast 1.25",
      "mass": 305,
      "balance": 32.0,
      "sw": 300,
      "twist": 14.5,
      "tensionMain": 24,
      "tensionCross": 23
    }
    </UPDATE_DB>
    Let op: Neem het exacte "ID" over uit de context. Bevestig in de gewone tekst dat je de aanpassing hebt gedaan.

    Technische tuning kennis:
    - Racket Modellen & Snarenpatroon: Let op de NAAM van het racket. 18x20 vraagt om dunnere snaren of een lagere spanning dan 16x19.
    - Lood op 12 uur: +3.4 SW per gram.
    - Lood op 3 & 9 uur: +1.85 SW per gram (verhoogt TW fors).
    - Buttcap (0cm): verhoogt statisch gewicht, geen SW of TW toename.`;

    aiChatHistory.push({ role: "user", parts: [{ text: promptText }] });

    try {
        appendChatMessage('ai', '⏳ *HappyRacket AI is aan het typen...*');
        
        const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=${geminiApiKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                system_instruction: { parts: [{ text: systemPrompt }] },
                contents: aiChatHistory
            })
        });

        const data = await response.json();
        removeLastChatMessage();

        if (data.candidates && data.candidates[0].content) {
            let aiReply = data.candidates[0].content.parts[0].text;
            
            const updateRegex = /<UPDATE_DB>([\s\S]*?)<\/UPDATE_DB>/;
            const match = aiReply.match(updateRegex);
            
            if (match) {
                try {
                    let jsonStr = match[1].replace(/```json/g, '').replace(/```/g, '').trim();
                    const updateData = JSON.parse(jsonStr);
                    const rIndex = racketDatabase.findIndex(r => r.id == updateData.id);
                    
                    if (rIndex >= 0) {
                        const r = racketDatabase[rIndex];
                        if (updateData.name) r.name = updateData.name;
                        if (updateData.stringName) r.stringName = updateData.stringName;
                        if (updateData.mass !== undefined) r.mass = parseFloat(updateData.mass);
                        if (updateData.balance !== undefined) r.balance = parseFloat(updateData.balance);
                        if (updateData.sw !== undefined) {
                            r.sw = parseFloat(updateData.sw);
                            r.swMeasurements = [r.sw]; 
                        }
                        if (updateData.twist !== undefined) {
                            r.twist = parseFloat(updateData.twist);
                            r.twistMeasurements = [r.twist]; 
                        }
                        if (updateData.tensionMain !== undefined) r.tensionMain = parseFloat(updateData.tensionMain);
                        if (updateData.tensionCross !== undefined) r.tensionCross = parseFloat(updateData.tensionCross);
                        
                        recalcDerivedMetrics(r); 
                        localStorage.setItem('racket_db', JSON.stringify(racketDatabase));
                        renderDatabase(); 
                    }
                } catch(e) {
                    console.error("AI Database Update Error:", e);
                }
                aiReply = aiReply.replace(updateRegex, '').trim();
            }

            aiChatHistory.push({ role: "model", parts: [{ text: aiReply }] });
            appendChatMessage('ai', aiReply);
            
        } else {
            appendChatMessage('ai', '❌ Error: ' + (data.error ? data.error.message : 'Unknown'));
        }
    } catch (err) {
        removeLastChatMessage();
        appendChatMessage('ai', '❌ API Error: ' + err.message);
    }
}

function appendChatMessage(sender, text) {
    const msgDiv = document.createElement('div');
    msgDiv.classList.add('chat-msg', sender === 'user' ? 'user-msg' : 'ai-msg');
    
    let formattedText = text
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
        .replace(/(?<!<[^>]*)\*(?![^<]*>)/g, '') 
        .replace(/\n\n/g, '<br><br>') 
        .replace(/\n/g, '<br>'); 
        
    msgDiv.innerHTML = (sender === 'ai' ? `<strong>HappyRacket AI:</strong><br><br>` : '<strong>You/Jij:</strong><br>') + formattedText;
    aiChatContainer.appendChild(msgDiv);
    aiChatContainer.scrollTop = aiChatContainer.scrollHeight;
}

function removeLastChatMessage() {
    const last = aiChatContainer.lastElementChild;
    if (last) last.remove();
}

// --- Functies voor de Bewerk Losse Metingen Modal ---
window.updateTempMeasure = function(type, index, val) {
    const num = parseFloat(val) || 0;
    if (type === 'sw') tempEditSW[index] = num;
    else tempEditTW[index] = num;
};

window.deleteTempMeasure = function(type, index) {
    if (type === 'sw') tempEditSW.splice(index, 1);
    else tempEditTW.splice(index, 1);
    renderEditMeasurements();
};

function renderEditMeasurements() {
    swMeasurementsEditList.innerHTML = '';
    tempEditSW.forEach((val, i) => {
        const div = document.createElement('div');
        div.style.display = 'flex';
        div.style.gap = '8px';
        div.innerHTML = `
            <input type="number" class="dark-input" value="${val}" step="0.1" style="flex:1;" onchange="updateTempMeasure('sw', ${i}, this.value)">
            <button class="db-delete-btn" onclick="deleteTempMeasure('sw', ${i})">&times;</button>
        `;
        swMeasurementsEditList.appendChild(div);
    });

    twMeasurementsEditList.innerHTML = '';
    tempEditTW.forEach((val, i) => {
        const div = document.createElement('div');
        div.style.display = 'flex';
        div.style.gap = '8px';
        div.innerHTML = `
            <input type="number" class="dark-input" value="${val}" step="0.1" style="flex:1;" onchange="updateTempMeasure('tw', ${i}, this.value)">
            <button class="db-delete-btn" onclick="deleteTempMeasure('tw', ${i})">&times;</button>
        `;
        twMeasurementsEditList.appendChild(div);
    });
}

// --- Initialisatie & Events ---
document.addEventListener('DOMContentLoaded', () => {
    applyLanguage(currentLang);
    document.getElementById('languageSelect').addEventListener('change', (e) => applyLanguage(e.target.value));

    if (apiKeyInput) apiKeyInput.value = geminiApiKey;
    if (btnSaveApiKey) {
        btnSaveApiKey.addEventListener('click', () => {
            geminiApiKey = apiKeyInput.value.trim();
            localStorage.setItem('gemini_user_api_key', geminiApiKey);
            alert(t('alertSaved'));
        });
    }

    // Laad opgeslagen kalibratie- & staafwaarden voor Staaf 1 en Staaf 2
    if (calRod1Mass) calRod1Mass.value = savedRod1Mass;
    if (calRod1Length) calRod1Length.value = savedRod1LengthMm;
    if (calRod1Offset) calRod1Offset.value = savedRod1OffsetMm;

    if (calRod2Mass) calRod2Mass.value = savedRod2Mass;
    if (calRod2Length) calRod2Length.value = savedRod2LengthMm;
    if (calRod2Offset) calRod2Offset.value = savedRod2OffsetMm;

    if (calInputKappa) calInputKappa.value = KAPPA.toFixed(4);
    if (calInputI0) calInputI0.value = I_0.toFixed(5);
    updateSettingsCalDisplay();

    processCalibrationCalculations();
    populateStringDropdowns();
    renderDatabase();
    startSensors();

    navButtons.forEach(button => {
        button.addEventListener('click', () => {
            pages.forEach(p => p.classList.remove('active'));
            document.getElementById(button.dataset.page).classList.add('active');
            navButtons.forEach(b => b.classList.toggle('active', b === button));
        });
    });

    modeSWBtn.addEventListener('click', () => {
        currentMode = 'sw';
        modeSWBtn.classList.add('active');
        modeTwistBtn.classList.remove('active');
        cardSW.classList.add('active');
        cardTW.classList.remove('active');
        if (activeModeBadge) activeModeBadge.innerText = t('badgeSW');
        if (historySectionTitle) historySectionTitle.innerText = t('historyTitleSW');
        updateMeasurementGroupDisplay();
        updateUIState(sensorAvailable ? 'ready_to_measure' : 'error');
    });

    modeTwistBtn.addEventListener('click', () => {
        currentMode = 'twist';
        modeTwistBtn.classList.add('active');
        modeSWBtn.classList.remove('active');
        cardTW.classList.add('active');
        cardSW.classList.remove('active');
        if (activeModeBadge) activeModeBadge.innerText = t('badgeTW');
        if (historySectionTitle) historySectionTitle.innerText = t('historyTitleTW');
        updateMeasurementGroupDisplay();
        updateUIState(sensorAvailable ? 'ready_to_measure' : 'error');
    });

    btnStartAICoach.addEventListener('click', () => {
        const rId = aiSelectRacket.value;
        const r = racketDatabase.find(item => item.id == rId);

        let contextPrompt = r ? `Tuning advies voor: "${r.name}".\n` : `Algemeen tuning advies.\n`;

        const tM = aiTargetMass.value ? `${aiTargetMass.value}g` : 'Ongewijzigd';
        const tBP = aiTargetBal.value ? `${aiTargetBal.value}cm` : 'Ongewijzigd';
        const tSW = aiTargetSW.value ? `${aiTargetSW.value} SW` : 'Ongewijzigd';
        const tTW = aiTargetTW.value ? `${aiTargetTW.value} TW` : 'Ongewijzigd';

        contextPrompt += `Doelen: Massa: ${tM} | Balans: ${tBP} | SW: ${tSW} | TW: ${tTW}\nAnalyseer: haalbaar met lood? Zo ja, waar en hoeveel?`;

        appendChatMessage('user', `Analyseer tuning doelen: Massa: ${tM} | Balans: ${tBP} | SW: ${tSW} | TW: ${tTW}`);
        
        let dbContext = "[VERBORGEN DATA START]\nAlle rackets:\n";
        racketDatabase.forEach(rk => {
            dbContext += `[ID: ${rk.id}] "${rk.name}": Massa=${rk.mass}g, Balans=${rk.balance}cm, SW=${rk.sw||'?'}, TW=${rk.twist||'?'}, Snaar="${rk.stringName||'Geen'}" (${rk.tensionMain}/${rk.tensionCross}kg)\n`;
        });
        if (r) dbContext += `\nActief: "${r.name}"\n`;
        dbContext += "[VERBORGEN DATA EINDE]\n\n";

        callGeminiAPI(dbContext + contextPrompt);
    });

    btnSendChat.addEventListener('click', () => {
        const text = aiChatInput.value.trim();
        if (!text) return;
        
        appendChatMessage('user', text); 
        aiChatInput.value = '';

        let dbContext = "[VERBORGEN DATA START]\nAlle rackets in de database:\n";
        if (racketDatabase.length === 0) {
            dbContext += "- Leeg.\n";
        } else {
            racketDatabase.forEach(r => {
                dbContext += `[ID: ${r.id}] "${r.name}": Massa=${r.mass}g, Balans=${r.balance}cm, SW=${r.sw||'?'}, TW=${r.twist||'?'}, Snaar="${r.stringName||'Geen'}" (${r.tensionMain}/${r.tensionCross}kg)\n`;
            });
        }

        let activeRacketContext = "";
        const rId = aiSelectRacket.value;
        if (rId) {
            const r = racketDatabase.find(item => item.id == rId);
            if (r) activeRacketContext = `\nActief in UI: "${r.name}".`;
        }

        const promptToSend = `${dbContext}${activeRacketContext}\n[VERBORGEN DATA EINDE]\n\nVraag van de klant: ${text}`;
        
        callGeminiAPI(promptToSend);
    });

    aiChatInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') btnSendChat.click();
    });

    aiSelectRacket.addEventListener('change', () => {
        const r = racketDatabase.find(item => item.id == aiSelectRacket.value);
        if (r) {
            aiTargetMass.value = r.mass;
            aiTargetBal.value = r.balance;
            aiTargetSW.value = r.sw || '';
            aiTargetTW.value = r.twist || '';
        }
    });

    if (infoToggleBtn && rodInfoBox) infoToggleBtn.addEventListener('click', () => rodInfoBox.classList.toggle('show'));
    if (infoConversionBtn && infoConversionBox) infoConversionBtn.addEventListener('click', () => infoConversionBox.classList.toggle('show'));
    if (infoStringBtn && infoStringBox) infoStringBtn.addEventListener('click', () => infoStringBox.classList.toggle('show'));

    currentDisplayValue.style.cursor = 'pointer';
    currentDisplayValue.addEventListener('click', promptManualInput);

    cardSW.style.cursor = 'pointer';
    cardSW.addEventListener('click', () => {
        if (currentMode !== 'sw') modeSWBtn.click();
    });

    cardTW.style.cursor = 'pointer';
    cardTW.addEventListener('click', () => {
        if (currentMode !== 'twist') modeTwistBtn.click();
    });

    if (mainActionBtn) {
        mainActionBtn.addEventListener('click', () => {
            if (sensorAvailable) {
                startMeasurementWorkflow();
            } else {
                promptManualInput();
            }
        });
    }

    if (addMeasurementBtn) {
        addMeasurementBtn.addEventListener('click', () => {
            const currentList = currentMode === 'sw' ? swMeasurements : twistMeasurements;
            if (currentList.length > 0) {
                if (!confirm(t('confirmNew'))) return;
            }

            if (currentMode === 'sw') {
                swMeasurements = [];
                swFitHistory = [];
                valOverviewSW.innerText = '-';
            } else {
                twistMeasurements = [];
                twistFitHistory = [];
                valOverviewTW.innerText = '-';
            }
            updateMeasurementGroupDisplay();
            updateUIState(sensorAvailable ? 'ready_to_measure' : 'error');
        });
    }

    if (btnSaveRacket) btnSaveRacket.addEventListener('click', saveCurrentRacketToDB);
    if (btnExportCSV) btnExportCSV.addEventListener('click', exportToCSV);

    modalCloseBtn.addEventListener('click', () => racketDetailModal.classList.remove('active'));

    btnToggleStrungState.addEventListener('click', () => {
        isStrungMeasured = !isStrungMeasured;
        btnToggleStrungState.innerText = isStrungMeasured ? t('modalStrung') : t('modalUnstrung');
        const r = racketDatabase.find(item => item.id === activeModalRacketId);
        if (r) updateStrungConversion(r);
    });

    modalSelectMain.addEventListener('change', () => {
        const r = racketDatabase.find(item => item.id === activeModalRacketId);
        if (r) updateStrungConversion(r);
    });

    modalSelectCross.addEventListener('change', () => {
        const r = racketDatabase.find(item => item.id === activeModalRacketId);
        if (r) updateStrungConversion(r);
    });

    btnSaveModalString.addEventListener('click', () => {
        const r = racketDatabase.find(item => item.id === activeModalRacketId);
        if (r) {
            const newMass = parseNumInput(modalMassInput.value, r.mass);
            const newBalance = parseNumInput(modalBalanceInput.value, r.balance);
            const newSW = parseNumInput(modalSWInput.value, 0);
            const newTwist = parseNumInput(modalTwistInput.value, 0);

            let overwriteWarning = false;
            if ((newSW !== r.sw && r.swMeasurements && r.swMeasurements.length > 1) || 
                (newTwist !== r.twist && r.twistMeasurements && r.twistMeasurements.length > 1)) {
                overwriteWarning = true;
            }

            if (overwriteWarning) {
                if (!confirm(t('confirmOverrideMeasurements'))) {
                    return; 
                }
            }

            if (newSW !== r.sw) r.swMeasurements = [newSW];
            if (newTwist !== r.twist) r.twistMeasurements = [newTwist];

            r.name = modalRacketNameInput.value.trim() || r.name;
            r.mass = newMass;
            r.balance = newBalance;
            r.sw = newSW;
            r.twist = newTwist;

            recalcDerivedMetrics(r);

            r.stringName = modalStringNameInput.value.trim();
            r.stringMainProfile = modalSelectMain.value;
            r.stringCrossProfile = modalSelectCross.value;
            r.tensionMain = parseNumInput(modalTensionMain.value, 0);
            r.tensionCross = parseNumInput(modalTensionCross.value, 0);

            localStorage.setItem('racket_db', JSON.stringify(racketDatabase));
            
            alert(t('alertSaved'));
            renderDatabase();
            updateStrungConversion(r);
        }
    });

    btnOpenEditMeasurements.addEventListener('click', () => {
        const r = racketDatabase.find(item => item.id === activeModalRacketId);
        if (!r) return;
        tempEditSW = r.swMeasurements ? [...r.swMeasurements] : (r.sw ? [r.sw] : []);
        tempEditTW = r.twistMeasurements ? [...r.twistMeasurements] : (r.twist ? [r.twist] : []);
        renderEditMeasurements();
        editMeasurementsModal.classList.add('active');
    });

    closeEditMeasurementsBtn.addEventListener('click', () => {
        editMeasurementsModal.classList.remove('active');
    });

    btnAddTempSW.addEventListener('click', () => {
        tempEditSW.push(0);
        renderEditMeasurements();
    });

    btnAddTempTW.addEventListener('click', () => {
        tempEditTW.push(0);
        renderEditMeasurements();
    });

    btnSaveEditedMeasurements.addEventListener('click', () => {
        const r = racketDatabase.find(item => item.id === activeModalRacketId);
        if (!r) return;

        tempEditSW = tempEditSW.filter(v => v > 0);
        tempEditTW = tempEditTW.filter(v => v > 0);

        r.swMeasurements = [...tempEditSW];
        r.twistMeasurements = [...tempEditTW];

        if (r.swMeasurements.length > 0) {
            r.sw = parseFloat((r.swMeasurements.reduce((a,b)=>a+b,0) / r.swMeasurements.length).toFixed(1));
        } else {
            r.sw = 0;
        }

        if (r.twistMeasurements.length > 0) {
            r.twist = parseFloat((r.twistMeasurements.reduce((a,b)=>a+b,0) / r.twistMeasurements.length).toFixed(1));
        } else {
            r.twist = 0;
        }

        recalcDerivedMetrics(r);
        localStorage.setItem('racket_db', JSON.stringify(racketDatabase));
        
        modalSWInput.value = r.sw || '';
        modalTwistInput.value = r.twist || '';

        renderDatabase();
        updateStrungConversion(r);
        
        editMeasurementsModal.classList.remove('active');
        alert(t('alertSaved'));
    });

    btnModalLoadToMeasure.addEventListener('click', () => {
        const r = racketDatabase.find(item => item.id === activeModalRacketId);
        if (!r) return;

        racketNameInput.value = r.name;
        racketMassInput.value = r.mass;
        racketBalanceInput.value = r.balance;
        swMeasurements = r.swMeasurements ? [...r.swMeasurements] : (r.sw ? [r.sw] : []);
        twistMeasurements = r.twistMeasurements ? [...r.twistMeasurements] : (r.twist ? [r.twist] : []);
        
        valOverviewSW.innerText = r.sw ? r.sw.toFixed(1) : '-';
        valOverviewTW.innerText = r.twist ? r.twist.toFixed(1) : '-';
        
        updateMeasurementGroupDisplay();

        racketDetailModal.classList.remove('active');
        pages.forEach(p => p.classList.remove('active'));
        document.getElementById('measurePage').classList.add('active');
        navButtons.forEach(b => b.classList.toggle('active', b.dataset.page === 'measurePage'));
    });

    btnModalOpenInAI.addEventListener('click', () => {
        const r = racketDatabase.find(item => item.id === activeModalRacketId);
        if (!r) return;

        racketDetailModal.classList.remove('active');
        pages.forEach(p => p.classList.remove('active'));
        document.getElementById('aiPage').classList.add('active');
        navButtons.forEach(b => b.classList.toggle('active', b.dataset.page === 'aiPage'));

        aiSelectRacket.value = r.id;
        aiTargetMass.value = r.mass;
        aiTargetBal.value = r.balance;
        aiTargetSW.value = r.sw || '';
        aiTargetTW.value = r.twist || '';
    });

    // --- Rackethouder (afstand aanslag tot as) ---
    const holderSelect = document.getElementById('holderSelect');
    if (holderSelect) {
        holderSelect.value = holderId;
        holderSelect.addEventListener('change', () => {
            holderId = holderSelect.value;
            machineAxisMm = HOLDERS[holderId].axisMm;
            localStorage.setItem('racket_holder', holderId);
            // Een andere houder heeft een andere eigen traagheid, dus oude staafmetingen tellen niet meer mee
            btnResetCalMeasurements.click();
            if (calStatusHint) calStatusHint.innerText = `⚠️ ${t('holderChanged')}`;
            alert(t('holderChanged'));
        });
    }

    // --- 2-Staven Kalibratie Events ---
    if (btnCalibrateT1) {
        btnCalibrateT1.addEventListener('click', () => {
            startRodCalibrationMeasurement(1, btnCalibrateT1);
        });
    }

    if (btnCalibrateT2) {
        btnCalibrateT2.addEventListener('click', () => {
            startRodCalibrationMeasurement(2, btnCalibrateT2);
        });
    }

    if (btnAutoOffset1) {
        btnAutoOffset1.addEventListener('click', () => {
            const len = parseNumInput(calRod1Length.value, 500);
            calRod1Offset.value = ((len / 2.0) + HOLDERS[holderId].rodSeatMm).toFixed(1);
            saveRodInputsToStorage();
            processCalibrationCalculations();
        });
    }

    if (btnAutoOffset2) {
        btnAutoOffset2.addEventListener('click', () => {
            const len = parseNumInput(calRod2Length.value, 500);
            calRod2Offset.value = ((len / 2.0) + HOLDERS[holderId].rodSeatMm).toFixed(1);
            saveRodInputsToStorage();
            processCalibrationCalculations();
        });
    }

    if (btnResetCalMeasurements) {
        btnResetCalMeasurements.addEventListener('click', () => {
            calReadingsT1 = [];
            calReadingsT2 = [];
            tempT1 = null;
            tempT2 = null;
            if (calT1Display) calT1Display.innerText = "- s";
            if (calT2Display) calT2Display.innerText = "- s";
            if (calCount1Badge) calCount1Badge.innerText = "0x gemeten";
            if (calCount2Badge) calCount2Badge.innerText = "0x gemeten";
            // Herstel eventuele ontspoorde waarden in de invoervelden naar veilige startwaarden
            if (calInputI0 && (parseNumInput(calInputI0.value, 0) > 0.015 || parseNumInput(calInputI0.value, 0) <= 0.00001)) {
                calInputI0.value = DEFAULT_I0.toFixed(5);
            }
            if (calInputKappa && (parseNumInput(calInputKappa.value, 0) > 20 || parseNumInput(calInputKappa.value, 0) <= 0.1)) {
                calInputKappa.value = DEFAULT_KAPPA.toFixed(4);
            }
            if (calStatusHint) calStatusHint.innerText = "Metingen gereset. Meet nu Staaf 1 en Staaf 2.";
        });
    }

    [calRod1Mass, calRod1Length, calRod1Offset, calRod2Mass, calRod2Length, calRod2Offset].forEach(inputEl => {
        if (inputEl) {
            inputEl.addEventListener('input', () => {
                saveRodInputsToStorage();
                processCalibrationCalculations();
            });
        }
    });

    // Handmatige aanpassingen in Kappa of I0 direct opslaan zonder te worden overschreven
    if (calInputKappa) {
        calInputKappa.addEventListener('input', () => {
            const val = parseNumInput(calInputKappa.value, -1);
            if (val > 0) {
                KAPPA = val;
                localStorage.setItem('cal_kappa', KAPPA);
                updateSettingsCalDisplay();
            }
        });
    }

    if (calInputI0) {
        calInputI0.addEventListener('input', () => {
            const val = parseNumInput(calInputI0.value, -1);
            if (val >= 0) {
                I_0 = val;
                localStorage.setItem('cal_i0', I_0);
                updateSettingsCalDisplay();
            }
        });
    }

    if (btnSaveCalibration) {
        btnSaveCalibration.addEventListener('click', () => {
            saveRodInputsToStorage();

            if (calInputKappa && calInputKappa.value) {
                KAPPA = parseNumInput(calInputKappa.value, DEFAULT_KAPPA);
                localStorage.setItem('cal_kappa', KAPPA);
            }
            if (calInputI0 && calInputI0.value) {
                I_0 = parseNumInput(calInputI0.value, DEFAULT_I0);
                localStorage.setItem('cal_i0', I_0);
            }
            // κ in het invoerveld komt uit gecorrigeerde periodes zodra er een staaf gemeten is
            if (tempT1 || tempT2) markCalibrationAmpCorrected();
            updateSettingsCalDisplay();
            if (calStatusHint) {
                calStatusHint.innerText = `✅ Actief en opgeslagen: κ = ${KAPPA.toFixed(4)} Nm/rad | I₀ = ${I_0.toFixed(5)} kg·m²`;
            }
            alert(t('alertSaved'));
        });
    }
});

function exportToCSV() {
    if (racketDatabase.length === 0) {
        alert(t('alertNoData'));
        return;
    }
    let csv = "Naam,Merk/Type Snaar,Massa(g),Balans(cm),Main Profiel,Main Kg,Cross Profiel,Cross Kg,SW,Twist,I_cm,Recoil,Datum\n";
    racketDatabase.forEach(r => {
        csv += `"${r.name}","${r.stringName || ''}",${r.mass},${r.balance},"${r.stringMainProfile || ''}",${r.tensionMain || 0},"${r.stringCrossProfile || ''}",${r.tensionCross || 0},${r.sw || 0},${r.twist || 0},${r.icm},${r.recoil},"${r.date}"\n`;
    });

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rackets_export_${new Date().toISOString().slice(0,10)}.csv`;
    a.click();
}