import 'expo-router/entry';
import { runFontDiagnostics } from './lib/fontDiagnostics';

const defaultHandler = ErrorUtils.getGlobalHandler();
ErrorUtils.setGlobalHandler((error, isFatal) => {
  if (__DEV__) {
    console.error('[GlobalError]', isFatal ? 'FATAL' : 'non-fatal', error.message);
    if (error.stack) {
      console.error('[GlobalError] Stack:', error.stack.split('\n').slice(0, 5).join('\n'));
    }
  } else if (isFatal) {
    console.error('[GlobalError] FATAL:', error.message);
  }
  defaultHandler(error, isFatal);
});

if (__DEV__) {
  runFontDiagnostics();
}
