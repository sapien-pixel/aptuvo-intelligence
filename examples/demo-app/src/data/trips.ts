export type Destination = { code: string; name: string; country: string; emoji: string; aliases: string[] };

export type Trip = {
  id: string;
  destination: string;
  country: string;
  title: string;
  nights: number;
  pricePerPerson: number; // USD
  rating: number;
  style: string;
  summary: string;
  highlights: string[];
};

export const DESTINATIONS: Destination[] = [
  { code: "lis", name: "Lisbon", country: "Portugal", emoji: "🇵🇹", aliases: ["lisboa"] },
  { code: "tok", name: "Tokyo", country: "Japan", emoji: "🇯🇵", aliases: [] },
  { code: "mex", name: "Mexico City", country: "Mexico", emoji: "🇲🇽", aliases: ["cdmx", "mexico"] },
  { code: "rey", name: "Reykjavik", country: "Iceland", emoji: "🇮🇸", aliases: ["reykjavík", "iceland"] },
  { code: "cpt", name: "Cape Town", country: "South Africa", emoji: "🇿🇦", aliases: ["capetown"] },
  { code: "kyo", name: "Kyoto", country: "Japan", emoji: "🇯🇵", aliases: [] },
  { code: "bcn", name: "Barcelona", country: "Spain", emoji: "🇪🇸", aliases: [] },
  { code: "nyc", name: "New York", country: "United States", emoji: "🇺🇸", aliases: ["nyc", "new york city", "manhattan"] },
];

type Seed = Omit<Trip, "id" | "destination" | "country">;

const SEEDS: Record<string, [Seed, Seed, Seed]> = {
  lis: [
    {
      title: "Alfama & Tram 28 Long Weekend",
      nights: 3,
      pricePerPerson: 640,
      rating: 4.7,
      style: "City break",
      summary: "Tiled lanes, fado nights and pastéis de nata in Lisbon's oldest quarter.",
      highlights: ["Boutique stay in Alfama", "Evening fado dinner", "Tram 28 and São Jorge Castle", "Belém pastry tasting"],
    },
    {
      title: "Lisbon & Sintra Palaces",
      nights: 4,
      pricePerPerson: 890,
      rating: 4.8,
      style: "Culture",
      summary: "Lisbon's viewpoints plus a guided day among Sintra's fairytale palaces.",
      highlights: ["Pena Palace guided visit", "Cabo da Roca sunset", "Time Out Market food crawl", "Miradouro walking tour"],
    },
    {
      title: "Atlantic Coast & Wine Escape",
      nights: 6,
      pricePerPerson: 1380,
      rating: 4.6,
      style: "Food & wine",
      summary: "A week split between Lisbon, Cascais beaches and Setúbal vineyards.",
      highlights: ["Cascais seaside hotel", "Arrábida vineyard lunch", "Sunset sail on the Tagus", "Cooking class with a local chef"],
    },
  ],
  tok: [
    {
      title: "Tokyo Neon & Neighborhoods",
      nights: 5,
      pricePerPerson: 1690,
      rating: 4.8,
      style: "City break",
      summary: "Shibuya, Shinjuku and the backstreets of Yanaka with a local guide.",
      highlights: ["Shibuya Sky at dusk", "Izakaya hopping in Omoide Yokocho", "teamLab Planets", "Yanaka old-town walk"],
    },
    {
      title: "Tokyo Food Lover's Week",
      nights: 7,
      pricePerPerson: 2450,
      rating: 4.9,
      style: "Food & wine",
      summary: "Tsukiji breakfasts, ramen counters and a kaiseki dinner to finish.",
      highlights: ["Tsukiji Outer Market tour", "Sushi-making class", "Depachika tasting", "Kaiseki dinner in Ginza"],
    },
    {
      title: "Tokyo & Hakone Hot Springs",
      nights: 6,
      pricePerPerson: 2180,
      rating: 4.7,
      style: "Relax",
      summary: "Four nights in Tokyo, then a ryokan with private onsen near Mt Fuji.",
      highlights: ["Ryokan with private onsen", "Lake Ashi cruise", "Hakone Open-Air Museum", "Romancecar train ride"],
    },
  ],
  mex: [
    {
      title: "CDMX Tacos & Murals",
      nights: 4,
      pricePerPerson: 720,
      rating: 4.7,
      style: "Food & wine",
      summary: "Street-food tours, Roma Norte cafés and Diego Rivera's murals.",
      highlights: ["Evening taco crawl", "Palacio Nacional murals", "Mercado de Coyoacán", "Mezcal tasting in Roma"],
    },
    {
      title: "Teotihuacán Sunrise & City",
      nights: 5,
      pricePerPerson: 1150,
      rating: 4.8,
      style: "Adventure",
      summary: "Hot-air balloon over the pyramids, then the best of the capital.",
      highlights: ["Balloon flight at sunrise", "Pyramid of the Sun climb", "Frida Kahlo Museum", "Xochimilco trajinera ride"],
    },
    {
      title: "Design & Art Weekend",
      nights: 3,
      pricePerPerson: 580,
      rating: 4.5,
      style: "Culture",
      summary: "Barragán houses, galleries and Condesa's art deco streets.",
      highlights: ["Casa Barragán visit", "Museo Soumaya", "Condesa architecture walk", "Chef's table dinner"],
    },
  ],
  rey: [
    {
      title: "Golden Circle & Northern Lights",
      nights: 4,
      pricePerPerson: 1490,
      rating: 4.8,
      style: "Adventure",
      summary: "Geysers, waterfalls and a guided aurora hunt from Reykjavik.",
      highlights: ["Þingvellir National Park", "Gullfoss and Geysir", "Northern lights jeep tour", "Sky Lagoon pass"],
    },
    {
      title: "South Coast Glaciers",
      nights: 6,
      pricePerPerson: 2290,
      rating: 4.9,
      style: "Adventure",
      summary: "Black-sand beaches, a glacier hike and the Jökulsárlón ice lagoon.",
      highlights: ["Glacier hike on Sólheimajökull", "Reynisfjara black-sand beach", "Jökulsárlón boat tour", "Seljalandsfoss waterfall"],
    },
    {
      title: "Reykjavik Weekend & Blue Lagoon",
      nights: 3,
      pricePerPerson: 990,
      rating: 4.5,
      style: "Relax",
      summary: "Harbour-side hotel, Icelandic food tour and an evening at the lagoon.",
      highlights: ["Blue Lagoon comfort entry", "Reykjavik food walk", "Hallgrímskirkja tower", "Whale-watching cruise"],
    },
  ],
  cpt: [
    {
      title: "Table Mountain & Cape Peninsula",
      nights: 5,
      pricePerPerson: 1240,
      rating: 4.8,
      style: "Adventure",
      summary: "Cable car up Table Mountain and a scenic drive to Cape Point.",
      highlights: ["Table Mountain cable car", "Boulders Beach penguins", "Chapman's Peak drive", "V&A Waterfront stay"],
    },
    {
      title: "Winelands Escape",
      nights: 6,
      pricePerPerson: 1620,
      rating: 4.9,
      style: "Food & wine",
      summary: "Stellenbosch and Franschhoek estates with a city stay in Cape Town.",
      highlights: ["Franschhoek wine tram", "Estate lunch pairing", "Bo-Kaap cooking class", "Kirstenbosch Gardens"],
    },
    {
      title: "Cape Town & Safari Add-on",
      nights: 8,
      pricePerPerson: 2890,
      rating: 4.7,
      style: "Adventure",
      summary: "City and coast, then two nights at a malaria-free game reserve.",
      highlights: ["Big Five game drives", "Robben Island tour", "Lion's Head sunset hike", "Camps Bay beach day"],
    },
  ],
  kyo: [
    {
      title: "Temples & Tea Ceremony",
      nights: 4,
      pricePerPerson: 1380,
      rating: 4.9,
      style: "Culture",
      summary: "Fushimi Inari at dawn, Gion evenings and a private tea ceremony.",
      highlights: ["Fushimi Inari early walk", "Private tea ceremony", "Kinkaku-ji Golden Pavilion", "Gion evening stroll"],
    },
    {
      title: "Arashiyama & Ryokan Retreat",
      nights: 3,
      pricePerPerson: 1190,
      rating: 4.7,
      style: "Relax",
      summary: "Bamboo groves, river boats and a traditional ryokan with kaiseki dinner.",
      highlights: ["Arashiyama bamboo grove", "Hozugawa river boat", "Ryokan kaiseki dinner", "Tenryū-ji gardens"],
    },
    {
      title: "Kyoto & Nara Explorer",
      nights: 5,
      pricePerPerson: 1540,
      rating: 4.6,
      style: "Culture",
      summary: "Kyoto's highlights plus a day trip to Nara's deer park and Tōdai-ji.",
      highlights: ["Nara deer park and Tōdai-ji", "Nishiki Market food tour", "Philosopher's Path walk", "Sake brewery visit in Fushimi"],
    },
  ],
  bcn: [
    {
      title: "Gaudí & Gothic Quarter",
      nights: 3,
      pricePerPerson: 690,
      rating: 4.7,
      style: "City break",
      summary: "Skip-the-line Sagrada Família, Park Güell and tapas in El Born.",
      highlights: ["Sagrada Família guided entry", "Park Güell", "Gothic Quarter walk", "Tapas crawl in El Born"],
    },
    {
      title: "Barcelona Beach & Tapas",
      nights: 5,
      pricePerPerson: 1090,
      rating: 4.6,
      style: "Relax",
      summary: "Barceloneta beach days, rooftop bars and Boqueria market mornings.",
      highlights: ["Beachfront hotel", "La Boqueria tasting", "Sunset catamaran", "Paella cooking class"],
    },
    {
      title: "Catalonia Wine & Montserrat",
      nights: 6,
      pricePerPerson: 1420,
      rating: 4.8,
      style: "Food & wine",
      summary: "City stay plus Penedès cava cellars and the mountain monastery.",
      highlights: ["Montserrat monastery and rack railway", "Penedès cava tasting", "Casa Batlló at night", "Girona day trip"],
    },
  ],
  nyc: [
    {
      title: "Manhattan Classics",
      nights: 4,
      pricePerPerson: 1590,
      rating: 4.6,
      style: "City break",
      summary: "Central Park, a Broadway show and the view from the Top of the Rock.",
      highlights: ["Broadway show tickets", "Top of the Rock", "Central Park bike tour", "The Met"],
    },
    {
      title: "Brooklyn & Food Halls",
      nights: 3,
      pricePerPerson: 1190,
      rating: 4.5,
      style: "Food & wine",
      summary: "Williamsburg stays, pizza pilgrimages and Smorgasburg on the weekend.",
      highlights: ["Brooklyn Bridge walk", "Smorgasburg food market", "Pizza tour", "DUMBO sunset"],
    },
    {
      title: "Holiday Lights in New York",
      nights: 5,
      pricePerPerson: 2140,
      rating: 4.8,
      style: "Culture",
      summary: "Rockefeller tree, ice skating and festive markets across the city.",
      highlights: ["Rockefeller Center rink", "Bryant Park Winter Village", "Dyker Heights lights tour", "Jazz night in the Village"],
    },
  ],
};

export const TRIPS: Trip[] = DESTINATIONS.flatMap((d) =>
  SEEDS[d.code]!.map((s, i) => ({ id: `tp_${d.code}_${i + 1}`, destination: d.name, country: d.country, ...s })),
);

const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").trim().toLowerCase();

/** Matches a free-text destination ("tokyo", "Lisboa", "NYC") to one of the 8 destinations. */
export function findDestination(query: string): Destination | undefined {
  const q = norm(query);
  if (!q) return undefined;
  return (
    DESTINATIONS.find((d) => norm(d.name) === q || d.aliases.some((a) => norm(a) === q)) ??
    DESTINATIONS.find((d) => q.includes(norm(d.name)) || norm(d.name).includes(q))
  );
}

export const tripsFor = (d: Destination): Trip[] => TRIPS.filter((t) => t.destination === d.name);
export const findTrip = (id: string): Trip | undefined => TRIPS.find((t) => t.id === id);
