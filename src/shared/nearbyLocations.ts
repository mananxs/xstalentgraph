/**
 * The place picker of the filters mirrors Naukri's: region options, the top metropolitan cities, and the places near a chosen city within a radius.
 * The names are the ones Naukri lists, so each place that is chosen here can be selected there one by one. Distances are APPROXIMATE (straight-line
 * to the city centre, rounded): Naukri's own radius list can differ a little.
 */
export const REGION_OPTIONS = ["Anywhere in India", "Anywhere in North India", "Anywhere in South India", "Anywhere in East India", "Anywhere in West India", "Any International Location"] as const;
export const METRO_CITIES = ["Bengaluru", "Mumbai", "New Delhi", "Hyderabad", "Chennai", "Pune", "Kolkata", "Ahmedabad"] as const;
export const RADII_KM = [10, 25, 50, 75, 100] as const;

export interface Nearby { name: string; km: number }
export const NEARBY: Record<string, Nearby[]> = {
  "New Delhi": [
    { name: "Noida", km: 20 }, { name: "Loni", km: 25 }, { name: "Ghaziabad", km: 25 }, { name: "Gurugram", km: 30 }, { name: "Faridabad", km: 30 }, { name: "Bahadurgarh", km: 35 },
    { name: "Greater Noida", km: 40 }, { name: "Manesar", km: 40 }, { name: "Muradnagar", km: 40 }, { name: "Dadri", km: 45 }, { name: "Modinagar", km: 45 }, { name: "Farrukhnagar", km: 45 },
    { name: "Baghpat", km: 48 }, { name: "Khekada", km: 50 }, { name: "Kharkhoda", km: 50 }, { name: "Pilkhuwa", km: 50 },
  ],
  Bengaluru: [
    { name: "Electronic City", km: 18 }, { name: "Whitefield", km: 18 }, { name: "Yelahanka", km: 20 }, { name: "Anekal", km: 30 }, { name: "Hoskote", km: 30 }, { name: "Nelamangala", km: 30 },
    { name: "Bidadi", km: 30 }, { name: "Devanahalli", km: 35 }, { name: "Hosur", km: 40 }, { name: "Ramanagara", km: 50 }, { name: "Tumkur", km: 70 },
  ],
  Mumbai: [
    { name: "Navi Mumbai", km: 20 }, { name: "Thane", km: 25 }, { name: "Mira Road", km: 30 }, { name: "Panvel", km: 35 }, { name: "Dombivli", km: 45 }, { name: "Bhiwandi", km: 45 },
    { name: "Kalyan", km: 50 }, { name: "Vasai", km: 50 }, { name: "Virar", km: 60 }, { name: "Alibag", km: 95 },
  ],
  Hyderabad: [
    { name: "Secunderabad", km: 10 }, { name: "Medchal", km: 25 }, { name: "Patancheru", km: 30 }, { name: "Shamshabad", km: 30 }, { name: "Ibrahimpatnam", km: 35 },
    { name: "Bhongir", km: 50 }, { name: "Sangareddy", km: 55 }, { name: "Shadnagar", km: 55 }, { name: "Vikarabad", km: 75 },
  ],
  Chennai: [
    { name: "Tambaram", km: 25 }, { name: "Avadi", km: 25 }, { name: "Sriperumbudur", km: 40 }, { name: "Tiruvallur", km: 45 }, { name: "Ponneri", km: 50 }, { name: "Chengalpattu", km: 55 },
    { name: "Mahabalipuram", km: 55 }, { name: "Kanchipuram", km: 70 },
  ],
  Pune: [
    { name: "Pimpri-Chinchwad", km: 15 }, { name: "Hinjewadi", km: 20 }, { name: "Talegaon", km: 30 }, { name: "Chakan", km: 30 }, { name: "Saswad", km: 30 }, { name: "Shirur", km: 50 },
    { name: "Lonavala", km: 65 }, { name: "Baramati", km: 100 },
  ],
  Kolkata: [
    { name: "Howrah", km: 10 }, { name: "Salt Lake", km: 12 }, { name: "Dum Dum", km: 15 }, { name: "Barasat", km: 25 }, { name: "Barrackpore", km: 25 }, { name: "Serampore", km: 25 },
    { name: "Hooghly", km: 40 }, { name: "Kalyani", km: 55 },
  ],
  Ahmedabad: [
    { name: "Gandhinagar", km: 28 }, { name: "Sanand", km: 30 }, { name: "Kalol", km: 30 }, { name: "Dholka", km: 35 }, { name: "Viramgam", km: 45 }, { name: "Nadiad", km: 60 }, { name: "Mehsana", km: 70 },
  ],
  Jaipur: [{ name: "Sanganer", km: 15 }, { name: "Bagru", km: 30 }, { name: "Chomu", km: 35 }, { name: "Dausa", km: 55 }],
};

/** "Delhi", "Delhi NCR", "new delhi" -> the key used above. */
const ALIAS: Record<string, string> = { delhi: "New Delhi", "new delhi": "New Delhi", "delhi ncr": "New Delhi", ncr: "New Delhi", bangalore: "Bengaluru", bengaluru: "Bengaluru", bombay: "Mumbai", madras: "Chennai", calcutta: "Kolkata" };
export function nearbyKey(city: string): string | null {
  const k = city.trim().toLowerCase();
  const name = ALIAS[k] ?? Object.keys(NEARBY).find((c) => c.toLowerCase() === k) ?? null;
  return name && NEARBY[name] ? name : null;
}
export function nearbyOf(city: string, radiusKm: number): Nearby[] {
  const key = nearbyKey(city);
  return key ? (NEARBY[key] ?? []).filter((n) => n.km <= radiusKm) : [];
}
