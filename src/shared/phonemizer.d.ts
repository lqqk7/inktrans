declare module 'phonemizer' {
  export function phonemize(text: string, language?: string): Promise<string[]>;
}
