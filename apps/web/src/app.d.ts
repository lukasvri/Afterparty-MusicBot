declare global {
  namespace App {
    interface PageState {
      /** The address of the entry this one was opened on top of. See lib/ui/address.ts. */
      under?: string;
    }
  }
}
export {};
