// changelog.js — Fix 383 — HoornaarZoeken
// ============================================================
// Voeg nieuwe fixes BOVENAAN toe (nieuwste eerst).
//
// Structuur per entry:
//   version  — fix nummer, bijv. 'Fix 149'
//   date     — datum in YYYY-MM-DD formaat
//   category — één van: Kaart | Acties | Overzicht | GBIF |
//               Gebieden | Account | Privacy | Uiterlijk |
//               Algemeen | Filter
//   text     — gebruiksvriendelijke omschrijving (max ~120 tekens)
// ============================================================

const CHANGELOG = [
  {
    version: 'Fix 383', date: '2026-12-24',
    category: 'Gebieden',
    text: 'Deelgebied splitsen: in het bewerk-kaartje ✂️ Splitsen, teken een snijlijn dwars over het gebied. Het grootste deel houdt naam en koppelingen, het andere deel krijgt dezelfde kleur en de naam Kopie van …'
  },
  {
    version: 'Fix 382', date: '2026-12-24',
    category: 'Gebieden',
    text: 'Menu van een deelgebied is korter: Samenvoegen zit nu in het bewerk-kaartje (met eerst de vraag om een backup), backup en import in Beheer. Het bewerk-kaartje kun je inklappen (▴) om vrij te tekenen'
  },
  {
    version: 'Fix 381', date: '2026-12-24',
    category: 'Gebieden',
    text: 'Het menu van een deelgebied toont nu ook de naam van het deelgebied'
  },
  {
    version: 'Fix 380', date: '2026-12-24',
    category: 'Gebieden',
    text: 'Samenvoegen: de naad tussen twee ingeladen wijken wordt nu ook gedicht als hun randen tot 25 m van elkaar afwijken, zodat er geen scheidingslijn in het samengevoegde gebied blijft'
  },
  {
    version: 'Fix 379', date: '2026-12-24',
    category: 'Gebieden',
    text: 'Deelgebieden samenvoegen: lang indrukken op een deelgebied › Samenvoegen met… en kies de buren. Naam, kleur en coördinator blijven, vrijwilligers worden samengevoegd'
  },
  {
    version: 'Fix 378', date: '2026-12-24',
    category: 'Gebieden',
    text: 'Deelgebieden: backup downloaden (GeoJSON), een backup of ander GeoJSON-bestand importeren, of de CBS-wijken of -buurten van de gemeente inladen — toevoegen of de huidige set vervangen. Via Beheer › Overzicht of lang indrukken op een deelgebied'
  },
  {
    version: 'Fix 377', date: '2026-12-23',
    category: 'Gebieden',
    text: 'Gemeente- of wijkgrens zet je nu aan in het filter (🗺️ Grens tonen). De grens blijft dan zichtbaar op de kaart, en bij tekenen van een deelgebied klikken de punten erop vast'
  },
  {
    version: 'Fix 376', date: '2026-12-23',
    category: 'Gebieden',
    text: 'Grens bij tekenen: de keuze staat nu in het blokje bovenin (bedekt Klaar en de bolletjes niet meer) en de grenslijnen zijn vereenvoudigd, zodat tekenen en vastklikken vlot blijft'
  },
  {
    version: 'Fix 375', date: '2026-12-23',
    category: 'Gebieden',
    text: 'Bij tekenen of bewerken van een deelgebied kun je de gemeentegrens (Kadaster) of de wijkgrenzen (CBS) tonen; hoekpunten klikken vast op de grens'
  },
  {
    version: 'Fix 374', date: '2026-12-23',
    category: 'Beheer',
    text: 'Het oude veld zenderactie bij de lokpot is uit de app gehaald; de admin kan het in Beheer › Overzicht ook uit de opgeslagen meldingen wissen'
  },
  {
    version: 'Fix 373', date: '2026-12-23',
    category: 'Gebieden',
    text: 'Boven een bolletje van een deelgebied verschijnt weer het wijzende handje (nu al op de grotere raakrand)'
  },
  {
    version: 'Fix 372', date: '2026-12-23',
    category: 'Gebieden',
    text: 'Bolletjes van een deelgebied zijn met de muis makkelijker te pakken: een grotere (onzichtbare) raakrand en een grijphandje'
  },
  {
    version: 'Fix 371', date: '2026-12-22',
    category: 'Help',
    text: 'Help bij het menu (❓ Uitleg bij dit menu, of help met het menu open) en een ?-knopje in het venster van een melding, het zichtlijn-kaartje en de opsporing. Uitleg over Beheer klopt nu voor elke rol. Het menu op een lege plek heet nu Nieuwe melding'
  },
  {
    version: 'Fix 370', date: '2026-12-22',
    category: 'Help',
    text: 'Help in expert-modus opent direct op Dit scherm: uitleg van de knoppen, tikken en lang indrukken, en de iconen op de kaart. De uitleg van het proces staat er niet meer'
  },
  {
    version: 'Fix 369', date: '2026-12-22',
    category: 'Opsporing',
    text: 'Tijdens een opsporing staan alleen de gekozen zichtlijnen op de kaart; met 🐝 Lijnen in de balk pas je de keuze aan. Bij afronden vraagt de app per lijn of de hoornaar nog kandidaat is. Nieuwe opsporingsactie kan ook als er nog een loopt: die rond je dan eerst af'
  },
  {
    version: 'Fix 368', date: '2026-12-22',
    category: 'Opsporing',
    text: 'Eén keuze 🎯 Opsporing… bij een lokpot: eerst het overzicht met Actie vervolgen of Nieuwe opsporingsactie. Bij een nieuwe actie kies je de zichtlijnen (naam, kleur, afstand); kandidaten en betrouwbare lijnen staan bovenaan en zijn al aangevinkt'
  },
  {
    version: 'Fix 367', date: '2026-12-22',
    category: 'Kaart',
    text: 'Zichtlijn-kaartje: iedereen in het gebied kan de gemerkte hoornaar een naam geven (bijv. Groen 2 stippen) en de kleur wijzigen; de naam staat ook bij de lijn. Vliegtijd min en sec staan naast elkaar. Extra kleuren lichtgroen, lichtblauw en zwart'
  },
  {
    version: 'Fix 366', date: '2026-12-22',
    category: 'Kaart',
    text: 'Zichtlijn: tik op de lijn of op de gekleurde boog en het kaartje met alles opent direct (metingen, kandidaat zenderactie, omvang, kleur, opmerking, verbergen, boog herstellen, verwijderen). Een melding op de boog gaat voor; lang indrukken op de boog blijft een nieuwe melding. Zenderactie staat niet meer bij de lokpot'
  },
  {
    version: 'Fix 365', date: '2026-12-22',
    category: 'Kaart',
    text: 'Menu bij een melding heet nu Kies een actie, met het soort melding erbij (bijv. Kies een actie · Lokpot opgehangen)'
  },
  {
    version: 'Fix 364', date: '2026-12-22',
    category: 'Eenvoudige modus',
    text: 'De ring Jouw nieuwe melding staat alleen nog op de kaart van de eenvoudige modus, niet meer in expert-modus'
  },
  {
    version: 'Fix 361', date: '2026-12-22',
    category: 'Eenvoudige modus',
    text: 'Alleen je laatste melding uit de eenvoudige modus licht op (max 10 minuten), met het label Jouw nieuwe melding — nu ook op de kaart van de eenvoudige modus, die dan op je melding opent'
  },
  {
    version: 'Fix 360', date: '2026-12-22',
    category: 'Kaart',
    text: 'Gemerkte hoornaar op de zichtlijn: betrouwbare metingen (tijdstip + vliegtijd, per meting te laten vervallen), kandidaat voor zenderactie en omvang. De pot toont één icoontje: 📡 > 👍 > 🔥'
  },
  {
    version: 'Fix 359', date: '2026-12-22',
    category: 'Meldingen',
    text: 'Nest geruimd: de gegevens van het gevonden nest (datum, door, nesttype) staan ingeklapt onder de ruiming en kun je openklappen. Methode van ruimen kies je met iconen, met de nieuwe optie Handmatig. Datum van ruiming is zichtbaar en aan te passen'
  },
  {
    version: 'Fix 358', date: '2026-12-22',
    category: 'Beheer',
    text: 'Kopje Wie ben ik boven het blokje met naam, deelgebied en gebied van de coördinator'
  },
  {
    version: 'Fix 357', date: '2026-12-22',
    category: 'Beheer',
    text: 'Beheer › Gebruikers: Iemand uitnodigen staat nu onderaan, na je eigen vrijwilligers en de lijst om uit te kiezen'
  },
  {
    version: 'Fix 356', date: '2026-12-22',
    category: 'Gebieden',
    text: 'Deelgebied bewerken: op een groot scherm staan Klaar en Stop direct onder het blokje bovenin, en het blokje toont de gekoppelde coördinator (of Nog geen coördinator toegewezen)'
  },
  {
    version: 'Fix 355', date: '2026-12-22',
    category: 'Beheer',
    text: 'Duidelijkere tekst voor een coördinator zonder deelgebied'
  },
  {
    version: 'Fix 354', date: '2026-12-22',
    category: 'Beheer',
    text: 'Coördinator ziet bovenaan zijn naam, deelgebied en gebied. Hij kan vrijwilligers direct koppelen en ontkoppelen, ook vrijwilligers die al in een ander deelgebied zitten'
  },
  {
    version: 'Fix 353', date: '2026-12-22',
    category: 'Kaart',
    text: 'Nest gevonden en Nest geruimd zijn één melding: op het nest kies je 🧹 Nest geruimd melden en het icoon wordt Nest geruimd. In de tellingen tellen geruimde nesten ook mee bij gevonden nesten. Admin kan oude losse geruimd-meldingen samenvoegen met het nest ernaast'
  },
  {
    version: 'Fix 352', date: '2026-12-22',
    category: 'Beheer',
    text: 'Welkomstrondleiding alleen voor vrijwilligers en alleen de eerste keer (ook op een ander toestel). Coördinator ziet onder Mijn vrijwilligers alleen zijn eigen deelgebied, met vrijwilligers zonder deelgebied apart. Aan een deelgebied koppel je alleen nog de coördinator; vrijwilligers koppelt de coördinator in Beheer › Gebruikers'
  },
  {
    version: 'Fix 351', date: '2026-12-22',
    category: 'Eenvoudige modus',
    text: 'Een nieuwe melding uit de eenvoudige modus licht 10 minuten op met een oranje ring op de kaart van de maker'
  },
  {
    version: 'Fix 350', date: '2026-12-22',
    category: 'Kaart',
    text: 'Rechtermuisklik op een melding (o.a. op een Mac) opent niet meer na een seconde het menu Nieuw icoon'
  },
  {
    version: 'Fix 348', date: '2026-12-22',
    category: 'Beheer',
    text: 'Naam wijzigen: de knop Opslaan wordt pas groen als je de naam echt hebt aangepast'
  },
  {
    version: 'Fix 347', date: '2026-12-22',
    category: 'Meldingen',
    text: 'Nest gevonden: nesttype kies je met iconen (embryonaal, primair, secundair, verlaten)'
  },
  {
    version: 'Fix 346', date: '2026-12-22',
    category: 'Beheer',
    text: 'Beheer › Gebruikers: de naam van een vrijwilliger, coördinator of beheerder kun je nu corrigeren'
  },
  {
    version: 'Fix 345', date: '2026-12-22',
    category: 'Filter',
    text: 'Filter duidelijker: "alleen de omtrek" staat onder Polygonen tonen (alleen als die aan staat), en de periode heet nu Periode van de meldingen'
  },
  {
    version: 'Fix 344', date: '2026-12-21',
    category: 'Meldingen',
    text: 'Koninginnen gevangen: een foute telling verwijder je met het kruisje ✕ achter de regel (de knop −1 is weg)'
  },
  {
    version: 'Fix 342', date: '2026-12-21',
    category: 'Meldingen',
    text: 'Type val: Glazen pot heeft nu hetzelfde icoon als de val op de kaart'
  },
  {
    version: 'Fix 340', date: '2026-12-21',
    category: 'Meldingen',
    text: 'Val geplaatst: type val kies je met een icoon. Koninginnen gevangen is een eigen blok met +1/−1, en elke tik komt als regel met datum en tijd in het logboek'
  },
  {
    version: 'Fix 338', date: '2026-12-21',
    category: 'Kaart',
    text: 'Bij een lokpot: Opsporingsacties van deze pot bekijken en een lopende actie vervolgen (tik op de pot of houd hem ingedrukt)'
  },
  {
    version: 'Fix 337', date: '2026-12-21',
    category: 'Kaart',
    text: 'Zenderlabels en hoornaars alleen zichtbaar tijdens de opsporing. Nieuw in het filter: Laatste opsporingsacties, met Actie vervolgen'
  },
  {
    version: 'Fix 336', date: '2026-12-21',
    category: 'Kaart',
    text: 'Opsporing: is de zenderhoornaar terug, dan zit er een hoornaar op de pot; is hij vertrokken, dan vliegt er een hoornaar langs de zichtlijn'
  },
  {
    version: 'Fix 335', date: '2026-12-21',
    category: 'Kaart',
    text: 'Opsporing: bij een lokpot melden dat de zenderhoornaar terug is of weer vertrokken. Iedereen ziet het label met de tijd onder de pot'
  },
  {
    version: 'Fix 334', date: '2026-12-21',
    category: 'Kaart',
    text: 'Opsporing: lichte lokpotten alleen nog binnen 500 m van de startpot (⭐)'
  },
  {
    version: 'Fix 333', date: '2026-12-21',
    category: 'Kaart',
    text: 'Opsporing: startpot heeft een ster, lokpotten tot 500 m staan licht op de kaart en voeg je toe via ingedrukt houden. Betrouwbare gemerkte hoornaar is nu een duimpje 👍'
  },
  {
    version: 'Fix 332', date: '2026-12-21',
    category: 'Kaart',
    text: 'Opsporing duidelijker: compacte balk "Opsporing gestart", de potten van de actie staan op de kaart, en bij Potten zie je adres en aantal zichtlijnen'
  },
  {
    version: 'Fix 331', date: '2026-12-21',
    category: 'Filter',
    text: 'Meldingen bleven verborgen als de app werd afgesloten of bijgewerkt terwijl de opsporingsmodus aan stond. Opgelost'
  },
  {
    version: 'Fix 330', date: '2026-12-21',
    category: 'Security',
    text: 'Beveiligingsregels worden voortaan automatisch en gecontroleerd gepubliceerd'
  },
  {
    version: 'Fix 329', date: '2026-12-21',
    category: 'Kaart',
    text: 'Opsporing per actie: met datum en tijd, eigen vlaggetjes, pins en cirkels, extra lokpotten toevoegen en afronden met uitkomst. Acties staan in het overzicht'
  },
  {
    version: 'Fix 328', date: '2026-12-21',
    category: 'Algemeen',
    text: 'Overal dezelfde namen: Waarneming, Lokpot opgehangen, Val geplaatst, Nest gevonden en Nest geruimd (filter, menu, meldingen, help en rapport)'
  },
  {
    version: 'Fix 327', date: '2026-12-21',
    category: 'Beheer',
    text: 'Iemand uitnodigen: in Beheer › Gebruikers staat de link om je aan te melden, met knoppen Delen en Kopiëren. iPhone: bovenbalk niet meer onder de klok'
  },
  {
    version: 'Fix 326', date: '2026-12-21',
    category: 'Uiterlijk',
    text: 'Nieuw app-icoon: een echte geelpoothoornaar in een groene peilcirkel. Installeer de app opnieuw als je het oude icoon nog ziet'
  },
  {
    version: 'Fix 324', date: '2026-12-21',
    category: 'Kaart',
    text: 'Meldingen als speld: de punt wijst de exacte plek aan. Lokpot is oranje, nest-icoon zonder kruis, plaatjes van lokpot en val kleiner. Randen van deelgebieden dunner'
  },
  {
    version: 'Fix 323', date: '2026-12-21',
    category: 'Security',
    text: 'Nieuwe aanmelders zien de gebruikerslijst niet meer; bij veel activiteit en betrouwbare hoornaar slaat de app de servertijd en je eigen naam op'
  },
  {
    version: 'Fix 322', date: '2026-12-21',
    category: 'Verbetering',
    text: 'Deelgebied tekenen: actiebalk bovenin (naam, kleur, coördinator, vrijwilligers, kopie, verwijderen), na het sluiten direct punten verschuiven, rest van de kaart uit tijdens tekenen, punt weghalen met 2× tikken'
  },
  {
    version: 'Fix 321', date: '2026-12-21',
    category: 'Verbetering',
    text: 'Venster van een melding overzichtelijker: vaste kop en knoppen, blokken (pot-status, gegevens, reacties) en zenderactie onderaan'
  },
  {
    version: 'Fix 320', date: '2026-12-20',
    category: 'Bugfix',
    text: 'Oude lokpotten en meldingen (van voor het gebiedsveld) kunnen weer bijgewerkt worden, zoals veel activiteit en betrouwbare hoornaar'
  },
  {
    version: 'Fix 319', date: '2026-12-20',
    category: 'Help',
    text: 'Nieuwe help die het proces volgt (Aan de slag, Zo werkt het, Hoe doe ik…), een rondleiding voor nieuwe vrijwilligers en een vraagteken bij elke stap van de eenvoudige modus'
  },
  {
    version: 'Fix 318', date: '2026-12-20',
    category: 'Acties',
    text: 'Lokpot: knop Veel activiteit (met datum en tijd) en vinkje Betrouwbare gemerkte hoornaar; zichtbaar op de kaart met 🔥 en ★'
  },
  {
    version: 'Fix 317', date: '2026-12-20',
    category: 'Acties',
    text: 'Wijzigingen aan deelgebieden (tekenen, vorm, naam, kleur, koppelen, verwijderen) staan in Mijn acties'
  },
  {
    version: 'Fix 316', date: '2026-12-20',
    category: 'Beheer',
    text: 'Admin: lokpotten met zichtlijnen in één keer goedzetten (niet meer te verplaatsen)'
  },
  {
    version: 'Fix 315', date: '2026-12-20',
    category: 'Beheer',
    text: 'Admin: oude gebiedsnamen omzetten; reacties maximaal één per 10 seconden'
  },
  {
    version: 'Fix 314', date: '2026-12-20',
    category: 'Beheer',
    text: 'Nieuw beheerscherm voor iedereen (kaartjes, zoeken, deelgebieden koppelen); eigen kleur per rol en gesorteerd op gebiedsbeheerder, coördinator, vrijwilliger'
  },
  {
    version: 'Fix 313', date: '2026-12-20',
    category: 'Beheer',
    text: 'Testversie van een nieuw, telefoonvriendelijk beheerscherm (aan met ?beheer=nieuw achter het adres)'
  },
  {
    version: 'Fix 312', date: '2026-12-20',
    category: 'Beheer',
    text: 'Admin: niet meer gekoppelde foto\'s opsporen en opruimen; foto\'s alleen nog zichtbaar voor ingelogde gebruikers'
  },
  {
    version: 'Fix 311', date: '2026-12-20',
    category: 'Privacy',
    text: 'E-mailadressen afgeschermd; actielog per gebied wordt na 30 dagen opgeruimd; strengere beveiliging van opmaak'
  },
  {
    version: 'Fix 310', date: '2026-12-20',
    category: 'Acties',
    text: 'Reacties bij meldingen: iedereen in het gebied kan een regel toevoegen (max 100 tekens)'
  },
  {
    version: 'Fix 309', date: '2026-12-20',
    category: 'Algemeen',
    text: 'Zelf kiezen of de app in de eenvoudige modus start; GBIF tonen is nu een instelling per gebied'
  },
  {
    version: 'Fix 308', date: '2026-12-20',
    category: 'Privacy',
    text: 'Bij aanmelden kies je je gebied; alleen de beheerders van dat gebied zien je aanvraag'
  },
  {
    version: 'Fix 307', date: '2026-12-20',
    category: 'Algemeen',
    text: 'Melding bij een nieuwe versie met knop Bijwerken; nieuwe vrijwilligers starten in de eenvoudige modus'
  },
  {
    version: 'Fix 306', date: '2026-12-20',
    category: 'Beheer',
    text: 'Gebiedsbeheerder en coördinator beheren vrijwilligers in hun gebied; vrijwilligers koppelen aan deelgebieden; kaart opent op je deelgebied'
  },
  {
    version: 'Fix 305', date: '2026-12-20',
    category: 'Gebieden',
    text: 'Vorm bewerken met ✓ Klaar / ✕ Stop onderin; bolletjes verdwijnen daarna; hulptekst bij tekenen zit niet meer in de weg'
  },
  {
    version: 'Fix 304', date: '2026-12-20',
    category: 'Gebieden',
    text: 'Meldingen alleen binnen het gebied: de deelgebieden plus een instelbare marge (standaard 2 km); de kaart blijft binnen het gebied'
  },
  {
    version: 'Fix 303', date: '2026-12-20',
    category: 'Gebieden',
    text: 'Deelgebied koppelen aan een coördinator, met melding "niet jouw deelgebied"; tekenknoppen onderin en rood eerste punt'
  },
  {
    version: 'Fix 302', date: '2026-12-20',
    category: 'Beheer',
    text: 'Nieuwe rollen: gebiedsbeheerder (voorheen coördinator) en deelgebied-coördinator; alleen de admin maakt gebieden aan en wijst ze toe'
  },
  {
    version: 'Fix 301', date: '2026-12-20',
    category: 'Acties',
    text: 'Lokpot verplaatsen kan weer zolang er nog geen zichtlijnen aan gekoppeld zijn'
  },
  {
    version: 'Fix 300', date: '2026-12-20',
    category: 'Acties',
    text: 'Vrijwilligers wijzigen alleen eigen meldingen (1 week; vallen/lokpotten blijvend bijwerken). Lokpot niet meer verplaatsen; verwijderen neemt zichtlijnen mee na waarschuwing'
  },
  {
    version: 'Fix 298', date: '2026-12-20',
    category: 'Privacy',
    text: 'Coördinatoren zien alleen acties en kaartdata van hun eigen gebieden; foto opslaan probeert het automatisch opnieuw als het de eerste keer niet lukt'
  },
  {
    version: 'Fix 297', date: '2026-12-20',
    category: 'Kaart',
    text: 'Kleur van een zichtlijn wijzigen past nu ook altijd de boog aan; bogen worden niet meer per ongeluk gewist bij een trage verbinding'
  },
  {
    version: 'Fix 296', date: '2026-12-19',
    category: 'Privacy',
    text: 'Kleur van een zichtlijn wordt nu op alle toestellen bijgewerkt; foto verwijderen alleen door plaatser, coördinator of admin; opmerkingen max. 5000 tekens; strengere beveiliging'
  },
  {
    version: 'Fix 295', date: '2026-12-19',
    category: 'Privacy',
    text: 'Beveiliging: namen en opmerkingen worden veilig getoond, kaartdata alleen na acceptatie zichtbaar, externe bibliotheken vastgezet'
  },
  {
    version: 'Fix 293', date: '2026-12-17',
    category: 'Uiterlijk',
    text: 'Val-icoon heeft nu een roze trippit in de pot; in de help staan de iconen groter en zonder gekleurde rondjes'
  },
  {
    version: 'Fix 292', date: '2026-12-17',
    category: 'Algemeen',
    text: 'Sneller laden en vloeiender zoomen: logo als bestand i.p.v. 3x ingebed, icoon-data niet meer dubbel en kaart-iconen worden hergebruikt'
  },
  {
    version: 'Fix 291', date: '2026-12-17',
    category: 'Uiterlijk',
    text: 'Alle iconen staan nu op één plek; de nieuwe lokpot en val zie je ook in help, filter, beheer-overzicht en eenvoudige modus'
  },
  {
    version: 'Fix 290', date: '2026-12-17',
    category: 'Algemeen',
    text: 'Het versienummer in het zijmenu volgt nu ook automatisch de laatste update'
  },
  {
    version: 'Fix 286', date: '2026-12-17',
    category: 'Beheer',
    text: 'Een toegangsaanvraag weigeren werkt nu altijd, ook als het verwijderen van het account niet lukt'
  },
  {
    version: 'Fix 284', date: '2026-11-29',
    category: 'Kaart',
    text: 'Polygoon tekenen: teksten in het Nederlands en het eerste punt is rood zodat je de polygon kunt sluiten'
  },
  {
    version: 'Fix 283', date: '2026-11-29',
    category: 'Eenvoudige modus',
    text: 'De kaart met meldingen in de eenvoudige modus gebruikt dezelfde iconen en werkwijze als de expertkaart'
  },
  {
    version: 'Fix 282', date: '2026-11-29',
    category: 'Eenvoudige modus',
    text: 'Kaart met meldingen makkelijk bereikbaar en na een melding eenvoudig terug naar het keuzemenu'
  },
  {
    version: 'Fix 281', date: '2026-10-30',
    category: 'Algemeen',
    text: 'Demo direct proberen met #demo achter het adres'
  },
  {
    version: 'Fix 280', date: '2026-10-30',
    category: 'Algemeen',
    text: 'Help direct openen met #help achter het adres'
  },
  {
    version: 'Fix 277–279', date: '2026-08-17',
    category: 'Kaart',
    text: 'Zoekcirkels: niet meer per ongeluk bewerkbaar na herladen of eigen wijziging, en verwijderen werkt betrouwbaar'
  },
  {
    version: 'Fix 259', date: '2026-08-14',
    category: 'Kaart',
    text: 'De gekozen kaartlaag wordt onthouden tussen sessies'
  },
  {
    version: 'Fix 230', date: '2026-08-05',
    category: 'Help',
    text: 'Handleiding volledig herzien met inklapbare hoofdstukken'
  },
  {
    version: 'Fix 222', date: '2026-08-04',
    category: 'Help',
    text: 'Handleiding-pagina voor Vespa Finder signaalballetjes'
  },
  {
    version: 'Fix 289', date: '2026-12-17',
    category: 'Algemeen',
    text: 'Het versienummer onderin de help toont nu automatisch de laatste update (stond vast op een oud nummer)'
  },
  {
    version: 'Fix 288', date: '2026-12-17',
    category: 'Uiterlijk',
    text: 'Val-icoon: glazen pot op zijn kant met rode trechterdeksel met gaatjes en twee pootjes, zoals de echte val'
  },
  {
    version: 'Fix 287', date: '2026-12-17',
    category: 'Uiterlijk',
    text: 'Lokpot-icoon is beter zichtbaar: een glazen pot met fel rood deksel (ook als rode stip bij uitzoomen)'
  },
  {
    version: 'Fix 285', date: '2026-12-17',
    category: 'Account',
    text: 'Bij registreren geef je nu je naam, woonplaats en de reden van je aanvraag op, zodat beheer kan beoordelen of de aanvraag valide is. Deze gegevens worden niet bewaard: ze worden gewist zodra de aanvraag is geaccepteerd of geweigerd'
  },
  {
    version: 'Fix 215', date: '2026-07-24',
    category: 'Algemeen',
    text: 'Foto toevoegen kan nu ook bij een normale zichtlijn in expert-modus (was al mogelijk bij iconen en bij "Hoornaar gemerkt"). Foto\'s worden nu ook echt opgeruimd bij verwijderen van een icoon/zichtlijn. Privacybeleid en hulp bijgewerkt'
  },
  {
    version: 'Fix 213–214', date: '2026-07-24',
    category: 'Algemeen',
    text: 'Foto-upload krijgt een duidelijke foutmelding i.p.v. oneindig te kunnen hangen · Bug opgelost waarbij de opslaan-knop na een geslaagde foto-upload onklikbaar bleef bij de volgende actie'
  },
  {
    version: 'Fix 212', date: '2026-07-24',
    category: 'Algemeen',
    text: 'Foto toevoegen bij alle acties (eenvoudige én expert modus) · Potjes-kaartje bij "Hoornaar gemerkt" centreert nu op je locatie · Nieuwe optie "Bekijk de kaart hier in de buurt"'
  },
  {
    version: 'Fix 209–211', date: '2026-07-24',
    category: 'Algemeen',
    text: 'Nieuwe "Eenvoudige modus": meldingen doen via een stap-voor-stap wizard met grote knoppen, GPS-locatie of zelf aanwijzen, en een aparte "Hoornaar gemerkt bij een lokpot"-flow die een volwaardige zichtlijn aanmaakt. Door beheer instelbaar per gebruiker, met een grote knop om terug te schakelen'
  },
  {
    version: 'Fix 208', date: '2026-07-24',
    category: 'Kaart',
    text: 'Polygoon bewerken afsluiten via dubbelklik werkt nu betrouwbaar — checkt of de klik echt binnen de vorm valt, ook als het vlak tijdens bewerken tijdelijk niet-interactief is'
  },
  {
    version: 'Fix 207', date: '2026-07-24',
    category: 'Kaart',
    text: 'Kalibratie-instellingen bij de zichtlijn zitten nu onder een inklapbaar "⚙️ Kalibratie-instellingen" kopje — popup blijft compact op kleine schermen'
  },
  {
    version: 'Fix 206', date: '2026-07-24',
    category: 'Kaart',
    text: 'Kompasmeting flink nauwkeuriger: gebruikt altijd de meest betrouwbare sensorbron i.p.v. toevallig de eerst-binnenkomende. Vast N/Z-kompasje rechtsboven op de kaart toegevoegd'
  },
  {
    version: 'Fix 205', date: '2026-07-24',
    category: 'Kaart',
    text: 'Kompascorrectie kan nu aan/uit gezet worden bij het meten van een zichtlijn (handig om de ruwe meting te zien) · Reset-knop toegevoegd'
  },
  {
    version: 'Fix 204', date: '2026-07-24',
    category: 'Kaart',
    text: 'Nieuwe waaier-kalibratie voor het kompas: sleep de pijl naar de richting die je zelf weet te kloppen, de correctie wordt automatisch berekend'
  },
  {
    version: 'Fix 203', date: '2026-07-24',
    category: 'Kaart',
    text: 'Kompascorrectie is per toestel (elk toestel heeft een eigen afwijking) · Negatieve correctiewaarde werkt nu ook op mobiel (stapknoppen i.p.v. typen)'
  },
  {
    version: 'Fix 201', date: '2026-07-24',
    category: 'Kaart',
    text: 'In-/uitzoomen gaat geleidelijker (ook tussenliggende niveaus, handig voor exacte screenshots) · Polygoon bewerken kan afgesloten worden met dubbelklik in de vorm'
  },
  {
    version: 'Fix 200', date: '2026-07-24',
    category: 'Kaart',
    text: 'Kompas bij zichtlijn is een stuk nauwkeuriger · Snap-functie polygonen verbeterd (gebieden sluiten makkelijker naadloos aan) · Nieuw: scherm actief houden tijdens gebruik'
  },
  {
    version: 'Fix 166', date: '2026-03-22',
    category: 'Algemeen',
    text: 'Demo account (demo@hoornaarzoeken.nl) toont welkomstpopup bij inloggen met uitleg over Wageningen en Rhenen als testgebieden'
  },
  {
    version: 'Fix 165', date: '2026-03-22',
    category: 'Algemeen',
    text: 'Versienummer zichtbaar onderin de sidebar — handig om te controleren of de nieuwste versie geladen is'
  },
  {
    version: 'Fix 164', date: '2026-03-22',
    category: 'Kaart',
    text: 'Polygoon bewerken (Vorm bewerken aan/uit) werkt weer correct — punten verplaatsen en opslaan'
  },
  {
    version: 'Fix 163–162', date: '2026-03-22',
    category: 'Kaart',
    text: 'Lang indrukken op kaartmarkers geeft nu altijd het contextmenu — browser "afbeelding opslaan" popup op mobiel is geblokkeerd'
  },
  {
    version: 'Fix 159', date: '2026-03-22',
    category: 'Beheer',
    text: 'Beheer-scherm opent weer correct — fout bij laden van beheerscherm opgelost'
  },
  {
    version: 'Fix 158', date: '2026-03-22',
    category: 'Gebieden',
    text: 'Corrupte sectoren (banaan-vorm) worden automatisch opgeruimd bij inloggen. Nieuw contextmenu-optie "🔧 Sector herstellen" op zichtlijnen'
  },
  {
    version: 'Fix 155', date: '2026-03-20',
    category: 'Kaart',
    text: 'Kompas meet nu 3 seconden lang en toont gemiddelde richting — nauwkeuriger dan directe meting. Live weergave tijdens meten'
  },
  {
    version: 'Fix 154', date: '2026-03-20',
    category: 'Algemeen',
    text: 'Help-teksten volledig bijgewerkt met nieuwe iconen, uitleg over zichtlijnen, actielijst, account verwijderen en kompas'
  },
  {
    version: 'Fix 153', date: '2026-03-20',
    category: 'Kaart',
    text: 'Zichtlijn: stopwatch tijd ook handmatig invoerbaar (klik op de tijd). Kompas-knop meet 3 seconden en vult richting automatisch in — bij bekende richting geen kaart-klik meer nodig'
  },
  {
    version: 'Fix 152', date: '2026-03-19',
    category: 'Uiterlijk',
    text: 'Nest-icoon vernieuwd — zelfde nestvorm als "nest geruimd" maar zonder kadertje en zonder rood kruis'
  },
  {
    version: 'Fix 150–151', date: '2026-03-19',
    category: 'Uiterlijk',
    text: 'Val-icoon verbeterd: rechtopstaande cilinder met rood roosterkapje en roze trippit vloeistof. Bijgewerkt op kaart, filter, actielijst én overzicht'
  },
  {
    version: 'Fix 149', date: '2026-03-18',
    category: 'Algemeen',
    text: 'Changelog staat nu in een apart bestand (changelog.js) — nieuwe fixes bovenaan toevoegen is veel eenvoudiger'
  },
  {
    version: 'Fix 148', date: '2026-03-17',
    category: 'Algemeen',
    text: 'Changelog verplaatst naar eigen bestand (changelog.js) voor eenvoudig beheer'
  },
  {
    version: 'Fix 147', date: '2026-03-17',
    category: 'Uiterlijk',
    text: 'Nieuwe iconen voor val (cilinder met rood roosterkapje) en lokpot (glazen pot met amber vloeistof). Overal dezelfde iconen — filter, actielijst en overzicht tonen nu dezelfde afbeeldingen als op de kaart'
  },
  {
    version: 'Fix 146', date: '2026-03-17',
    category: 'Kaart',
    text: 'Kleurkiezer toegevoegd aan zichtlijn popup — kies direct de kleur voor lijn en sector bij aanmaken'
  },
  {
    version: 'Fix 145', date: '2026-03-17',
    category: 'Kaart',
    text: 'Zichtlijn toevoegen heeft nu een gestylde popup met stopwatch — meet de vliegtijd heen+terug, klik "← Gebruik tijd" voor automatische afstandsberekening. Afstand ook handmatig invulbaar. Admin kan de berekeningsinstelling (seconden per meter) aanpassen via Beheer → Gebieden'
  },
  {
    version: 'Fix 144', date: '2026-03-17',
    category: 'Algemeen',
    text: '"🆕 Verbeteringen aan de app" knop onderin het zijmenu — toont overzicht van alle verbeteringen gegroepeerd per categorie'
  },
  {
    version: 'Fix 143', date: '2026-03-17',
    category: 'Acties',
    text: 'Adres automatisch toegevoegd aan acties — bijv. "Waarneming · Molenstraat 4, Zeist"'
  },
  {
    version: 'Fix 141–142', date: '2026-03-17',
    category: 'Acties',
    text: 'Actielijst werkt nu ook na opnieuw inloggen — acties worden bewaard in de cloud'
  },
  {
    version: 'Fix 140', date: '2026-03-17',
    category: 'Privacy',
    text: 'Privacygevoelige informatie (namen, e-mails) niet meer zichtbaar in browserconsole'
  },
  {
    version: 'Fix 139', date: '2026-03-17',
    category: 'Account',
    text: 'Verzoek tot accountverwijdering via Beheer-scherm — nette popup zonder URL-balk'
  },
  {
    version: 'Fix 137', date: '2026-03-17',
    category: 'Account',
    text: 'Privacybeleid-link en accountverwijdering verplaatst naar Beheer-scherm (naast kruisje)'
  },
  {
    version: 'Fix 136', date: '2026-03-16',
    category: 'Acties',
    text: 'Actielijst toont standaard de afgelopen week · Beheerder ziet acties van heel zijn gebied · "Meer..." knop bij meer dan 10 acties'
  },
  {
    version: 'Fix 134', date: '2026-03-16',
    category: 'Kaart',
    text: 'Klik op icoon toont eigenschappen (lezen). Lang indrukken om te wijzigen. Nieuw icoon opent altijd direct het invulscherm'
  },
  {
    version: 'Fix 133', date: '2026-03-16',
    category: 'Algemeen',
    text: 'App hernoemd naar HoornaarZoeken'
  },
  {
    version: 'Fix 131', date: '2026-03-16',
    category: 'Uiterlijk',
    text: 'Nieuw app-icoon: gestileerde Aziatische hoornaar met nest op groene achtergrond'
  },
  {
    version: 'Fix 127', date: '2026-03-16',
    category: 'Acties',
    text: 'Acties worden opgeslagen in de cloud — na inloggen zie je direct je recente acties terug'
  },
  {
    version: 'Fix 122', date: '2026-03-15',
    category: 'Gebieden',
    text: 'Kaartpicker bij toevoegen nieuw gebied — klik op de kaart voor het centrum. Bbox wordt automatisch berekend en getoond op een kaartje'
  },
  {
    version: 'Fix 119–120', date: '2026-03-15',
    category: 'Gebieden',
    text: 'Admin kan nieuwe plaatsen toevoegen (bijv. Doorn, Soest). Zones worden direct beschikbaar in alle overzichten en voor gebruikerstoewijzing'
  },
  {
    version: 'Fix 117', date: '2026-03-15',
    category: 'GBIF',
    text: 'GBIF-waarnemingen nu correct zichtbaar op kaart na inloggen · "Toon ruwe velden" knop in GBIF Sync om data te inspecteren'
  },
  {
    version: 'Fix 116', date: '2026-03-15',
    category: 'GBIF',
    text: 'GBIF gebruikt nu de originele coördinaat van waarneming.nl (verbatim) in plaats van de afgeronde gridcoördinaat'
  },
  {
    version: 'Fix 115', date: '2026-03-15',
    category: 'Kaart',
    text: 'Polygoon kopiëren naar ander jaar — rechtsklik op een polygoon → "Kopiëren naar jaar"'
  },
  {
    version: 'Fix 113', date: '2026-03-15',
    category: 'Overzicht',
    text: 'Overzicht heeft nu een jaar-selector — bekijk tellingen uit 2025 of eerder'
  },
  {
    version: 'Fix 111', date: '2026-03-15',
    category: 'Overzicht',
    text: 'GBIF-waarnemingen uitsluiten uit overzichtstellingen via "GBIF uitsluiten" checkbox'
  },
  {
    version: 'Fix 110', date: '2026-03-14',
    category: 'GBIF',
    text: 'GBIF-waarnemingen komen nu onder het juiste jaar (2025 ipv 2026) · Knop om alle GBIF te verwijderen en opnieuw te importeren'
  },
  {
    version: 'Fix 109', date: '2026-03-14',
    category: 'Kaart',
    text: 'Eigenschappen popup toont nu adres bij de locatie · GBIF-data volledig zichtbaar in popup'
  },
  {
    version: 'Fix 107', date: '2026-03-14',
    category: 'Filter',
    text: 'Filters verplaatst naar trechter-knop op de kaart · Actie-log in zijbalk · Adres automatisch bij eigenschappen-popup'
  },
  {
    version: 'Fix 105', date: '2026-03-14',
    category: 'Kaart',
    text: 'Zijbalk sluit automatisch na wisselen van gebied of jaar · "Pending" en "Stabiele interactie" opties verwijderd'
  },
  {
    version: 'Fix 103', date: '2026-03-13',
    category: 'Kaart',
    text: 'Kaart wisselt direct bij kiezen van ander jaar of gebied — geen "Toepassen" meer nodig'
  },
  {
    version: 'Fix 102', date: '2026-03-13',
    category: 'Overzicht',
    text: 'Overzicht verplaatst naar Beheer-scherm als eigen tab · Vrijwilligers en beheerders hebben nu ook toegang tot het overzicht'
  },
];
