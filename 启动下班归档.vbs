Set fso = CreateObject("Scripting.FileSystemObject")
workDir = fso.GetParentFolderName(WScript.ScriptFullName)
Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = workDir
WshShell.Run "pythonw.exe """ & workDir & "\offwork_app.py""", 0, False
