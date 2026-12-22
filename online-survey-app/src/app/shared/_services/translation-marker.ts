// t-select loads assets/translation.<lang>.json into window.translation; the English string is the key.
export function _TRANSLATE(str: string) {
    const translation = typeof window !== 'undefined' && (window as any).translation;
    return (translation && translation[str]) || str;
}
