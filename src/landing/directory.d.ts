declare module 'virtual:resort-directory' {
  export interface DirectoryResort {
    id: string;
    name: string;
    country: string;
    place: string;
    subdivision?: string;
    region?: string;
    localName?: string;
    aliases?: string[];
    kind: 'mountain' | 'group' | 'weather';
    featured?: boolean;
    members?: string[];
    gap?: {reason: string; url: string; terrain?: {name: string; plan: string; topo: string}};
  }
  const rows: DirectoryResort[];
  export default rows;
}
