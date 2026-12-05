# Pegar esta línea en el archivo y guardar
oh-my-posh init pwsh --config "$env:LOCALAPPDATA\oh-my-posh\themes\jandedobbeleer.omp.json" | Invoke-Expression
Import-Module Terminal-Icons
Import-Module posh-git
Import-Module z
Set-PSReadLineOption -PredictionSource History
Set-PSReadLineOption -PredictionViewStyle ListView