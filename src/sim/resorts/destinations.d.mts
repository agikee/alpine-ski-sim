interface Destination {
  id: string;
  name: string;
  place: string;
  country: string;
  passes: string[];
  lat: number;
  lon: number;
  region?: string;
  subdivision?: string;
  group?: string;
}
declare const destinations: Destination[];
export default destinations;
