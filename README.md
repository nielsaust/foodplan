# Aan tafel

Een Nederlandstalige weekplanner voor het avondeten. De eerste keer dat je de app start, plant hij vanaf vandaag drie vegetarische, glutenvrije gerechten voor drie voorbeeldpersonen. De recepten zijn gebaseerd op de aangeleverde curry, linzenbolognese en tofu-edamame-roerbak.

## Lokaal starten met Docker

```sh
docker compose -f compose.local.yaml up --build -d
```

Gebruik hetzelfde commando om na een wijziging of `git pull` lokaal bij te werken. Compose bouwt het image en vervangt zo nodig de container. Het databasevolume blijft gekoppeld.

Voor lokale registratie kun je testmail in de Docker-log laten verschijnen. Zet dit in je lokale `.env` en draai het startcommando opnieuw:

```dotenv
FOODPLAN_LOCAL_MAIL=log
FOODPLAN_LEGACY_OWNER_EMAIL=niels@example.test
FOODPLAN_PUBLIC_URL=http://127.0.0.1:8787
```

Meld je aan met het ingestelde testadres en open de bevestigingslink uit `docker compose -f compose.local.yaml logs --tail 50 app`. Gebruik in de browser hetzelfde adres als in `FOODPLAN_PUBLIC_URL`. Met het ingestelde eigenaaradres neem je de bestaande lokale planning over.

Open [Aan tafel](http://localhost:8787). Hernoem de voorbeeldpersonen via **Huisgenoten**. Gebruik in de weekplanning de personenknop bij een dag om aan te geven wie mee-eet. Klik op een geplande maaltijd voor het geschaalde recept. Houd de titel ingedrukt en sleep naar een vrije dag, of kies een datum via het dagmenu. Via **Recepten** kun je gerechten toevoegen, aanpassen en meerdere kenmerken tegelijk filteren. De recepteditor bewaart ingrediënten in het recept en biedt publieke suggesties om te kopiëren. Via **Boodschappen** kun je de lijst met instelbare opmaak als tekst kopiëren.

```sh
docker compose -f compose.local.yaml logs -f app
docker compose -f compose.local.yaml down
```

Het volume `meals` bewaart de SQLite-database bij stoppen en opnieuw bouwen. De lokale poort bindt standaard aan loopback. Voor toegang op het LAN kun je `BIND_ADDRESS` instellen.

## VPS met nginx-proxy en Let's Encrypt

Kloon de repository als root op de VPS naar `/srv/docker-projects/foodplan` en gebruik branch `main`. Zet in die map een lokaal `.env`-bestand dat alleen root kan lezen (`chmod 600 .env`):

```dotenv
FOODPLAN_HOST=foodplan.nielsaust.nl
ACME_CONTACT_EMAIL=beheer@example.com
```

Gebruik optioneel `FOODPLAN_HOUSEHOLD_NAME` voor de groepsnaam en `FOODPLAN_MEMBER_NAMES` voor drie namen, gescheiden door komma’s. De namen vervangen de drie standaardnamen met behoud van aanwezigheid en portiefactor. De SQLite-database staat op de VPS in het Docker-volume `meals`.

Laat de hostnaam naar de VPS wijzen en controleer of de bestaande nginx-proxy en ACME-companion actief zijn. De standaard Compose-configuratie sluit aan op het externe netwerk `nginx-proxy` en geeft de hostnaam en interne poort door aan de proxy.

De website en goedgekeurde publieke recepten zijn zonder account toegankelijk. Weekplanning toont bezoekers een algemene kennismaking; Boodschappen, Huishouden en Privérecepten leggen de functie uit met een knop om een account aan te maken. Persoonlijke planning, recepten, beoordelingen en beheer vereisen een ingelogd account. De app controleert deze toegang ook op de API.

Gebruik de hostconfiguratie uit `deploy/foodplan.nielsaust.nl.nginx`: `auth_basic off` maakt de publieke website bereikbaar wanneer nginx-proxy nog een htpasswd-configuratie heeft. Controleer bij de eerste deploy HTTPS en dat `/api/state` en `/api/backup` zonder sessie HTTP 401 teruggeven.

```sh
cd /srv/docker-projects/foodplan
sudo install -d -m 0700 -o 1000 -g 1000 /srv/docker-projects/foodplan/.deploy
sudo docker compose up --build -d --wait
```

Bij migratie vanaf lokaal kun je via **Instellingen** een JSON-back-up downloaden en op de VPS terugzetten.

### Accounts en e-mail

Iedere gebruiker heeft voorlopig één groep. In **Huisgenoten** kan de groepseigenaar iemand per e-mail uitnodigen en het nieuwe account aan een bestaand huisgenootprofiel koppelen. Een nieuw account ontstaat pas nadat de gebruiker de link opent en een wachtwoord kiest. Wachtwoordherstel trekt bestaande sessies in.

Maak vóór de eerste uitrol van accounts een JSON-back-up via **Instellingen**. Stel op een bestaande installatie `FOODPLAN_LEGACY_OWNER_EMAIL` in op het adres van de toekomstige eigenaar. Registreer met dat adres en bevestig de link om de bestaande groep over te nemen. Vul bij registratie dezelfde naam in als bij het bestaande huisgenootprofiel om dat profiel te koppelen. Voor de ingestelde eigenaar blijft de bestaande groepsnaam gelden.

Zet ook `CLOUDFLARE_API_TOKEN`, `EMAIL_FROM_ADDRESS` en `EMAIL_FROM_NAME` in de afgeschermde `.env`. Gebruik een door Cloudflare toegestane afzender. Met `CLOUDFLARE_ACCOUNT_ID` verstuurt de server via de Cloudflare-API. Zonder account-ID gebruikt hij Cloudflare SMTP over TLS. Voor de lokale Compose-configuratie kun je `FOODPLAN_PUBLIC_URL` instellen als je een andere browser-URL dan `http://localhost:8787` gebruikt.

De eerste superuser komt uit `FOODPLAN_SUPERUSER_EMAIL`. Als die ontbreekt, gebruikt Foodplan het geverifieerde account voor `FOODPLAN_LEGACY_OWNER_EMAIL`. Via **Beheer** kan een superuser bestaande accounts uitnodigen voor beheer, accounts en groepen blokkeren en receptpublicaties beoordelen.

Een JSON-back-up uit Instellingen bevat de planningsgegevens van de groep. Voor een volledige serverback-up met accounts en groepslidmaatschappen heb je ook een consistente SQLite-back-up van het Docker-volume nodig.

### Automatisch deployen met een GitHub-webhook

De VPS verwerkt alleen ondertekende pushes naar `main` van `nielsaust/foodplan`. Het verzoek zet een seintje klaar. Systemd haalt daarna `main` op, bouwt de container en wacht tot die gezond is.

1. Genereer een aparte sleutel met `openssl rand -hex 32` en zet die in de afgeschermde VPS-`.env` als `DEPLOY_WEBHOOK_SECRET`. Gebruik dezelfde waarde in GitHub bij **Settings → Webhooks → Add webhook**. Houd de sleutel buiten Git.
2. Installeer de twee bestanden `deploy/foodplan-deploy.path` en `deploy/foodplan-deploy.service` in `/etc/systemd/system/`. Houd de checkout en de `.env` onder beheer van root, omdat systemd Docker als root aanroept. Voer `sudo systemctl daemon-reload` en `sudo systemctl enable --now foodplan-deploy.path` uit.
3. Plaats de inhoud van `deploy/foodplan.nielsaust.nl.nginx` in de hostspecifieke configuratie `/etc/nginx/vhost.d/foodplan.nielsaust.nl` van de bestaande proxy. De exacte webhookroute gebruikt de GitHub-handtekening voor authenticatie. De publieke website gebruikt geen proxylogin; de app beveiligt de privéfuncties met accounts. Controleer de proxyconfiguratie met `nginx -t` in de proxycontainer en herlaad die daarna.
4. Start de app opnieuw met `sudo docker compose up --build -d --wait`. Configureer de webhook met payload-URL `https://foodplan.nielsaust.nl/api/deploy`, contenttype `application/json`, SSL-verificatie aan en alleen het **push**-event. Controleer de ping in GitHub en volg de eerste deploy met `sudo journalctl -u foodplan-deploy.service -f`.

Een geldige push krijgt HTTP 202 zodra de deploy klaarstaat. De uitkomst van de deploy staat in het VPS-log. Na een mislukte deploy kun je dezelfde GitHub-delivery opnieuw versturen of `sudo systemctl start foodplan-deploy.service` uitvoeren.

## Ontwikkelen zonder Docker

Gebruik Node.js 22.13 of nieuwer.

```sh
npm ci
npm start
```

Start in een tweede terminal `npm run dev` en open de URL die Vite toont. Vite stuurt API-verzoeken door naar poort 8787. Voor een productiebuild buiten Docker gebruik je `npm run build` en open je na `npm start` de app op poort 8787. De standaarddatabase staat in `data/aan-tafel.sqlite`. Je kunt die locatie instellen met `DATABASE_PATH`.

## Opzet

- `domain/catalog.ts` bevat ingrediënten met vaste IDs en recepten met hoeveelheden voor één persoon. Een verwijzing zoals `{tofu}` of `{oil:0.5}` toont de geschaalde hoeveelheid van het ingrediënt in de bereidingsstap.
- `domain/planning.ts` bevat de datum-, portie- en boodschappenlogica, los van React.
- `server/` bevat een kleine HTTP-API met SQLite. Wijzigingen worden per actie atomair opgeslagen. Geopende apparaten die dezelfde server gebruiken, halen ongeveer elke vier seconden de actuele stand op.
- `src/` bevat de React-webinterface.

Huisgenoten hebben een handmatig instelbare portiefactor. De boodschappenlijst telt hoeveelheden uit geplande recepten samen voor de gekozen periode, vermeldt de gebruiksdatums en markeert indicatief wanneer je kort houdbare ingrediënten beter later kunt kopen. Losse boodschappen zijn gedeeld over alle periodes. Vinkjes voor receptingrediënten blijven gekoppeld aan dezelfde gebruiksdatums en hoeveelheden.

Offline synchronisatie wordt nog niet ondersteund.

## Recept toevoegen met een agent

Onder **Recepten → Recept toevoegen → Met AI assistent** kan ieder ingelogd
huishoudlid een tijdelijke instructie maken. Kopieer deze naar de agent en voeg
een receptlink of omschrijving toe. De instructie bevat het JSON-formaat, de
verplichte gegevens, regels voor doorvragen en het exacte vervaltijdstip.

- `POST /api/recipe-import-links` met een ingelogde sessie en JSON `{}` maakt een
  code die 15 minuten geldig is. Het antwoord bevat `path` en `expiresAt` (UTC).
  Een nieuwe code vervangt de vorige code van hetzelfde account en huishouden.
- `POST /api/recipe-import?code=…` met `Content-Type: application/json` voegt zonder
  sessie één privérecept toe. De code bepaalt het huishouden; de agent kan geen
  ander huishouden kiezen of bestaande recepten aanpassen. Deel de link alleen
  met de bedoelde agent; de query bevat een geheim (vermijd logging van deze query
  in infrastructuur). De database bewaart alleen een hash van de code.
- Het invoerformaat en een compleet voorbeeld staan in `domain/recipe-import.ts`.
  Ingrediënthoeveelheden gelden voor `servings`; opslag gebeurt per portie.
  Voedingswaarden zijn al per portie. Ingrediënten en eenheden worden in het recept
  zelf bewaard; publieke suggesties beperken de invoer niet. Bestaande kenmerken
  worden hergebruikt.
- Succes geeft HTTP 201 met `recipe: { id, title }`. Receptopslag en verbruik van
  de code gebeuren in één transactie. HTTP 400 laat de code beschikbaar voor een
  gecorrigeerd verzoek. Verlopen, vervangen of gebruikte codes geven HTTP 401;
  onjuist contenttype 415, te grote verzoeken 413 (maximaal 256 KiB).
- Geblokkeerde accounts/groepen en verwijderde lidmaatschappen kunnen de code
  niet meer gebruiken. De server haalt geen receptlinks op; de agent levert JSON.

Controleer de import met Node.js 22.13 of nieuwer:
`node --experimental-strip-types --test server/recipe-import.test.mjs`.

## Ingrediënten in recepten en publieke suggesties

Elk recept bewaart `ingredients: Record<string, Ingredient>` met een eigen kopie
van naam, eenheid, categorie en optionele vertalingen, plus de hoeveelheden per
portie in `amounts`. Een ID is uniek binnen het recept. Nieuwe ingrediënten in de
editor krijgen automatisch een Engelse code via de bestaande vertaalservice;
bij uitval verschijnt een melding en wordt een leesbare Nederlandse code gebruikt.
De codes blijven stabiel bij een naamswijziging. Stappen gebruiken `{spinach}`,
`{spinach:0.25}`, `{spinach:0.3333333333333333}` of `{spinach:0.5}`. De editor heeft
een keuzelijst voor alles, ¼, ⅓ en ½. De eenheid en naam zijn per recept te wijzigen.
Naar smaak gebruikt `unit: ""` en `amounts[id]: null`; dit schaalt niet mee.

Alternatieven staan in `ingredientChoices`, bijvoorbeeld
`{"spinach":["spinach","watercress"]}` met `amounts: {"spinach":200,"watercress":150}`.
Elke optie heeft zijn eigen ingrediëntkopie en hoeveelheid. De eerste optie is
de sleutel; een ingrediënt mag maar in één keuzegroep staan. Een stapverwijzing
naar een optie toont de hele keuze, of de gekozen optie voor die kookdag.
Bij AI-import krijgen alternatieven dezelfde optionele `ingredients[].choice`
code; de server maakt daar een keuzegroep van. Zie `domain/recipe-import.ts`.

De planning bewaart optionele `ingredientSelections`, bijvoorbeeld
`{"spinach":"watercress"}`, op de maaltijd. `POST /api/state` accepteert dit bij
`type: "meal"` en afzonderlijk met
`{"type":"ingredientSelections","date":"2026-12-07","selections":{"spinach":"watercress"}}`.
`selections: {}` maakt de keuze weer open. Kopiëren en verplaatsen behouden de
keuzes; kliekdagen gebruiken de keuze van hun kookdag. Als receptopties worden
verwijderd, vervallen de bijbehorende keuzes in de planning.

De boodschappenlijst toont een open keuze als één regel, bijvoorbeeld
**400 g Spinazie of 300 g Waterkers**. Na kiezen telt alleen die optie mee.
Automatische voedingswaardeschattingen worden bij keuzerecepten weggelaten om
niet beide opties op te tellen. Zelf ingevoerde voedingswaarden blijven gelden
voor het basisrecept. Gewone ingrediënten worden over recepten heen samengevoegd op genormaliseerde
naam én dezelfde eenheid. Verschillende eenheden blijven apart: er wordt geen
onbekende omrekening tussen gewicht, volume of stuks aangenomen.

Onder **Beheer → Publieke ingrediënten** maakt de beheerder publieke
suggesties aan en stelt per ingrediënt meerdere geschikte eenheden en een
standaardeenheid in. Namen hebben `translations.nl.name`; `name` blijft de
Nederlandse terugvalwaarde. De lijst biedt zoeken, categorie- en eenheidfilters,
sortering, compacte weergave en 10/20/50/100 regels per pagina. Categorieën zijn
apart te beheren. Beheerwijzigingen gelden voor toekomstige kopieën; bestaande
recepten en publicatieversies behouden hun gegevens. Receptpublicatie maakt
receptingrediënten niet publiek als suggestie. Receptkenmerken hebben een eigen beheerpagina voor publieke suggesties. Eigen
labels worden als kopie in het recept opgeslagen en hoeven niet te worden
goedgekeurd. Publieke kenmerken ondersteunen Nederlandse vertalingen en een
optioneel lokaal Lucide-icoon (ISC-licentie in `public/lucide/LICENSE`). Publieke catalogusexport bevat de ingrediënten in de recepten.

`GET /api/ingredients` is openbaar en alleen-lezen, zonder token. De volledige URL
is `https://<jouw-domein>/api/ingredients`. Het antwoord bevat `locale: "nl"`,
`optional: true`, `ingredients` met `units` en `translations.nl`, en de beschikbare
`units`. Alleen publieke suggesties komen terug, geen privégegevens. De
AI-instructie bevat automatisch deze URL; eigen ingrediënten blijven toegestaan.
`POST /api/auth/ingredient-create` is alleen voor superusers. Het bestaande
`ingredient-edit` accepteert ook `units`; `unit` moet daarin voorkomen.

## Migratie van bestaande recepten

Bij serverstart worden oude privérecepten en alle publicatieversies automatisch
omgezet in SQLite-transacties, voordat de server verzoeken accepteert. Bestaande
IDs, stapverwijzingen, hoeveelheden en planning blijven behouden. De oude
`customIngredients` worden na het kopiëren verwijderd; boodschappenstatussen
worden naar de nieuwe naam/eenheid-sleutels omgezet. Bij ontbrekende ingrediënten
breekt de migratie af en rolt de transactie terug, zodat ontbrekende brongegevens
eerst hersteld kunnen worden. Herhaald starten is veilig.

Maak vóór de eerste uitrol een consistente databaseback-up met de bestaande
back-upprocedure (inclusief WAL, of stop de app voordat je het bestand kopieert).
Handmatig uitvoeren met dezelfde database-instelling als de app:

```sh
DATABASE_PATH=data/aan-tafel.sqlite npm run migrate:ingredients
```

Dezelfde omzetting gebeurt bij herstel van oude huishoudback-ups. Nieuwe
back-ups bewaren de ingrediëntkopieën en planningkeuzes. Oudere appversies kennen
dit model niet; gebruik bij terugrollen ook de databaseback-up van vóór migratie.

Tests: `npm test` met Node.js 22.13 of nieuwer; `npm run build` controleert ook TypeScript.

Onder **Profiel** kies je metrische of Amerikaanse maateenheden. De app rekent de
weergave van het recept, de bereidingsstappen en de boodschappenlijst om; de
hoeveelheden en eenheden in het recept blijven opgeslagen zoals ingevoerd. Stuks
en tenen blijven gelijk. Het datamodel kan vertalingen per taal bewaren, met de
oorspronkelijke tekst als basis; er is nog geen taalkeuze in de app.

**Beheer → Publieke recepten overzetten** verplaatst geselecteerde recepten
inclusief hun publieke termen. Importeer op de bestemming als superuser;
recepten met hetzelfde ID worden overgeslagen. De Docker-volume met SQLite
blijft per omgeving apart. Voor imports boven de standaardlimiet van nginx
moet de VPS de bijgewerkte hostconfiguratie gebruiken (10 MB).

Huisgenoten met een account kunnen recepten één tot vijf sterren geven en hun eigen
stem wijzigen. Gele sterren bij publieke recepten tonen het gemiddelde van iedereen;
tik erop om alleen het huishoudgemiddelde te zien. Groene sterren bij privérecepten
gebruiken uitsluitend stemmen uit het huishouden. De informatieknop naast de sterren
opent uitleg en de stemknoppen; bij privérecepten staan daar ook de scores per huisgenoot.
Individuele stemmen van andere huishoudens worden niet gedeeld. Beoordelingen worden
apart in SQLite bewaard en vallen onder een volledige databaseback-up, niet onder de
JSON-back-up van de planningsgegevens.

Tests voor beoordelingen: `node --experimental-strip-types --test server/ratings.test.mjs`.

Tests voor publieke toegang en afgeschermde huishoudgegevens: `node --experimental-strip-types --test server/public-access.test.mjs` (voer eerst `npm run build` uit voor de paginacontroles).

### Recepten met een vaste bereidingsgrootte

Vink in de recepteditor **Dit recept maak je in hele schotels of vaste hoeveelheden**
aan en vul het aantal porties per bereiding in, bijvoorbeeld 4. De editor toont
ingrediënten voor die hele bereiding. De portiekeuze wordt 4, 8, 12, enzovoort.
De planning telt mee-eters en gekoppelde kliekdagen eerst op en rondt daarna naar
boven af. De boodschappenlijst gebruikt dezelfde hoeveelheid; zonder mee-eters
worden geen ingrediënten gerekend. Extra porties worden vermeld en kunnen als
kliekdag worden ingepland.

De recept- en import-API ondersteunen het optionele veld `minimumServings`:
een geheel getal van 1 tot 100. Weglaten of 1 betekent vrij schaalbaar, zodat
bestaande recepten blijven werken. Een hogere waarde is zowel minimum als
stapgrootte. Bij import blijft `servings` het aantal porties van de aangeleverde
ingrediënten: bijvoorbeeld `servings: 8, minimumServings: 4` voor ingrediënten
voor twee schotels. Opgeslagen `amounts` en voedingswaarden blijven per portie.
Het veld blijft behouden bij kopiëren, publiceren en back-ups. De gegenereerde
AI-instructies leggen het onderscheid en het gebruik van meerdere schotels uit.

### Planningkeuzes en kliekinstructies

Ingrediëntkeuzes worden uitsluitend in de dagplanning gemaakt, in het blok met
de geplande maaltijd. Het recept toont de alternatieven en gebruikt in zijn
stappen de keuze van de geopende kookdag.

Een kliekmaaltijd kan `leftoverInstructions` bevatten (optioneel, maximaal 1600
tekens). `type: "meal"` accepteert dit alleen samen met `leftoverOf`. Bestaande
instructies wijzig je met `{"type":"leftoverInstructions","date":"2026-12-09",
"instructions":"Verwarm in de oven."}` via `POST /api/state`. Een lege string
herstelt de standaardtekst. Weekkopieën en back-ups behouden de instructies;
ze veranderen de porties en boodschappen niet. De dagplanning bewaart gewijzigde
instructies ook bij het sluiten van het dagvenster.

Bestaande `customTags` en `tagIds` worden bij serverstart omgezet naar
receptgebonden `tagDetails` met Nederlandse namen; de oude huishoudlijst vervalt.
Publicatie maakt deze labels niet publiek als suggestie. `POST /api/auth/tag-save`
is alleen voor beheerders en accepteert `name`, optioneel `id`, `translations` en
`icon` uit de lokale iconenset. Een gekozen publiek kenmerk wordt met zijn naam
en icoon gekopieerd; latere beheerwijzigingen wijzigen bestaande recepten niet.

Publieke kenmerken hebben optioneel `allergy: true`. Deze vlag bepaalt de
allergiegroep in filters en profielvoorkeuren en de markering op receptkaarten.
De recepteditor gebruikt één kenmerkenkiezer, inclusief allergiekenmerken en
iconen. Suggesties worden op naam ontdubbeld; receptgebonden kopieën verschijnen
niet als aparte privésuggesties.

Beheerders kunnen via `POST /api/auth/tag-delete` (`id`) een publieke suggestie
verwijderen, ook een standaardlabel. Bestaande receptkopieën blijven intact.
`POST /api/auth/tag-icons-save` met `icons: string[]` bepaalt welke lokaal
meegeleverde Lucide-iconen beschikbaar zijn voor nieuwe toekenningen. De
selectie bevat zowel normale als doorgestreepte voedingssymbolen. De volledige
meegeleverde set staat in `domain/terms.ts`; er wordt geen externe SVG-invoer
geaccepteerd. Beide acties vereisen superuserrechten.
