export interface PublicationLease {
  id: string;
  owner: string;
  fence: number;
  checkOnly: boolean;
  cleanup: boolean;
  resumed: boolean;
}
