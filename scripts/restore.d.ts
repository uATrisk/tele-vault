export interface RestoreCLIOptions {
    force?: boolean;
    remote?: boolean;
    yes?: boolean;
    workerUrl?: string;
    accessToken?: string;
}
export declare function isLocalHostname(urlStr: string): boolean;
export declare function parseRestoreArgs(argv: string[]): {
    force: boolean;
    remote: boolean;
    yes: boolean;
};
export declare function runRestoreCLI(options?: RestoreCLIOptions): Promise<any>;
