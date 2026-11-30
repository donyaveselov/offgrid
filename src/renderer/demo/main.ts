// Entry of the web preview: the in-memory bridge first, then the app's own entry, unchanged.
import './install'
import '../src/main'
import './demo.css'
import { useChat } from '../src/stores/chat'

// Opens on a chat rather than the empty welcome page, so the preview shows answers straight away.
void useChat.getState().open('demo-reverse')
