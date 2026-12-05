import {useEffect,useState} from 'react'
export function useTheme(){
 const [theme,setTheme]=useState(()=>localStorage.getItem('portsync-theme')||'dark')
 useEffect(()=>{document.documentElement.dataset.theme=theme;localStorage.setItem('portsync-theme',theme)},[theme])
 return {theme,setTheme}
}
